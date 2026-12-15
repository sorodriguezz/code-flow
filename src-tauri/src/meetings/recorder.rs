//! The two inputs of a meeting, read through the system's audio API and written to disk as they
//! arrive.
//!
//! The microphone is the one «Dictar» uses (Settings' choice, or the default). The system channel is
//! what this computer plays — the other side of the call — recorded by loopback, which cpal opens
//! when an *output* device is asked for an input stream: a Core Audio process tap on macOS (14.6
//! and later, behind the "System audio recording" permission), WASAPI loopback on Windows.
//!
//! **Each channel has a thread of its own** that owns its stream from open to close (a cpal stream
//! is not `Send` everywhere), wakes every [`TICK`], and takes what the audio callback collected:
//! resampled to 16 kHz, written to the channel's pieces, measured for the waveform, and copied to
//! the live transcriber when there is one.
//!
//! **The microphone has a gain** ([`set_mic_gain`]) applied right after resampling, so the pieces,
//! the live text, the final transcription and the meter all hear the same signal — clipped to full
//! scale, as a too-high gain really would be. It changes while recording. [`monitor`] opens an input
//! without recording, for the meters shown before a meeting starts.
//!
//! **Both channels keep wall-clock time.** WASAPI loopback delivers nothing at all while nothing
//! plays — not silence, nothing — so a call with a quiet stretch would leave the system channel
//! shorter than the microphone's and every later line misplaced. A channel that has heard nothing
//! for a moment is padded with silence up to where the clock says it should be. Paused time is not
//! on the timeline: a pause is a cut, not a gap.
//!
//! **A device that goes away mid-meeting** (a headset unplugged) ends its stream with an error; the
//! thread drops it and opens the system's default again — after 1 s, then 2, 4… up to 30 — padding
//! the hole with silence so nothing later shifts. A glitch is not a lost device: an under- or
//! overrun (WASAPI loopback reports one whenever playback resumes after silence) is counted and
//! noted in the log now and then, and the stream goes on (`dictation::stream_health`).
//!
//! **The microphone can be changed while the meeting records** ([`MicSwitch`]): the channel's
//! thread opens the other one, and only once it runs lets the old one go — what the old one heard
//! last is kept, the timeline has no hole, and a microphone that does not open leaves the meeting
//! recording with the one it had.
//!
//! **On Windows each channel's thread enters COM's multithreaded apartment** before cpal runs on
//! it, and a default device that still refuses to open is opened by its concrete id — see
//! `dictation::stream_health` for the `RPC_E_CHANGED_MODE` this avoids.

use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, SampleFormat, SizedSample};

use super::audio::{peak, rms, Channel, ChunkWriter, Resampler, PER_MS};
use crate::dictation::stream_health::{self, Backoff, LogGate};

/// How often a channel's thread takes what was heard.
const TICK: Duration = Duration::from_millis(40);
/// Silence after which a channel that hears nothing is padded up to the clock.
const QUIET_PAD: Duration = Duration::from_millis(300);
/// How far behind the clock a channel may lag before it is padded.
const LAG_TOLERANCE_MS: i64 = 400;
/// The first wait before a lost device is looked for again; doubled after each failure.
const REOPEN_FIRST: Duration = Duration::from_secs(1);
/// The longest wait between two attempts.
const REOPEN_MAX: Duration = Duration::from_secs(30);
/// A stream that lived this long resets the wait: its device was fine, whatever ended it.
const HEALTHY: Duration = Duration::from_secs(30);
/// How often a channel that follows the system's default device asks which one that is. A headset
/// plugged in mid-call becomes the default; the stream already open does not follow it by itself —
/// on macOS the computer's audio stays tapped on the speakers it started on, and records silence.
const DEFAULT_CHECK: Duration = Duration::from_millis(1500);
/// A microphone that delivers nothing for this long is treated as lost and opened again. A
/// microphone always delivers (silence too); the system channel does not — Windows' loopback is
/// quiet while nothing plays — so only the microphone is watched this way.
const MIC_STALL: Duration = Duration::from_secs(4);
/// How long stopping waits for a channel's thread before leaving it behind: one stuck in the audio
/// system (a device in the middle of changing) must not keep «Detener» from answering.
const STOP_WAIT: Duration = Duration::from_secs(8);
/// At most one line per this long about glitches (under/overruns), and about failed reopens.
const GLITCH_LOG_EVERY: Duration = Duration::from_secs(60);
const REOPEN_LOG_EVERY: Duration = Duration::from_secs(30);

/// The microphone's gain as `f32` bits (1.0 to start with).
static MIC_GAIN: AtomicU32 = AtomicU32::new(0x3f80_0000);
/// The gain's range: −12 dB to +12 dB.
pub const GAIN_MIN: f32 = 0.25;
pub const GAIN_MAX: f32 = 4.0;

/// Sets the microphone's gain, for the recording under way and the next ones.
pub fn set_mic_gain(gain: f32) {
    let gain = if gain.is_finite() { gain.clamp(GAIN_MIN, GAIN_MAX) } else { 1.0 };
    MIC_GAIN.store(gain.to_bits(), Ordering::SeqCst);
}

pub fn mic_gain() -> f32 {
    f32::from_bits(MIC_GAIN.load(Ordering::SeqCst))
}

/// The microphone silenced in this app only — what CodeFlow captures becomes silence (the timeline
/// goes on), the device and every other app keep hearing it. Lifted when a recording stops.
static MIC_MUTED: AtomicBool = AtomicBool::new(false);

pub fn set_mic_muted(muted: bool) {
    MIC_MUTED.store(muted, Ordering::SeqCst);
}

/// The microphone's samples as this app keeps them: with the gain, or silence while muted.
fn shape_mic(samples: &mut [f32]) {
    if MIC_MUTED.load(Ordering::SeqCst) {
        samples.fill(0.0);
    } else {
        apply_gain(samples, mic_gain());
    }
}

/// `samples` times `gain`, clipped to full scale.
pub fn apply_gain(samples: &mut [f32], gain: f32) {
    if (gain - 1.0).abs() < 1e-3 {
        return;
    }
    for sample in samples {
        *sample = (*sample * gain).clamp(-1.0, 1.0);
    }
}

/// What a channel's level callback hears: the channel, its RMS and its peak (fractions of full scale).
pub type OnLevel = Arc<dyn Fn(Channel, f32, f32) + Send + Sync>;

/// What happened to a channel's input while recording, for the windows to say: `changed` (the
/// system's default device changed and the recording moved to it), `lost` (the device stopped
/// answering; it is being reopened) or `back` (reopened after a loss).
pub type OnNotice = Arc<dyn Fn(Channel, &'static str) + Send + Sync>;

/// The microphone was refused — the same code «Dictar» answers with.
pub const MIC_DENIED: &str = "MIC_DENIED";
pub const MIC_NONE: &str = "MIC_NONE";
/// The system audio could not be recorded: no permission (macOS) or no output device.
pub const SYSTEM_DENIED: &str = "SYSTEM_AUDIO_DENIED";

/// Audio on its way to the live transcriber.
pub struct LiveAudio {
    pub channel: Channel,
    pub samples: Vec<f32>,
}

/// What to record.
#[derive(Debug, Clone)]
pub struct Sources {
    /// An input's id (`dictation_device`), `""` for the default.
    pub mic_device: String,
    /// The output recorded as the call's side (`meetings_output_device`), `""` for the default.
    pub system_device: String,
    /// Record the computer's output too.
    pub system: bool,
}

/// The clock both channels keep.
struct Clock {
    started: Instant,
    paused_total_ms: AtomicU64,
    paused_at: Mutex<Option<Instant>>,
    paused: AtomicBool,
    stop: AtomicBool,
    /// Another microphone asked for, until the microphone's thread takes it.
    mic_switch: Mutex<Option<SwitchRequest>>,
    /// The same, for the output recorded as the call's side.
    system_switch: Mutex<Option<SwitchRequest>>,
}

/// A microphone to go on with, and where to say whether it opened.
struct SwitchRequest {
    /// Which request this is, so one that gave up waiting withdraws itself and no other.
    id: u64,
    device: String,
    reply: Sender<Result<(), String>>,
}

static SWITCH_IDS: AtomicU64 = AtomicU64::new(0);

/// How long [`MicSwitch::to`] waits for the microphone's thread to answer.
const SWITCH_WAIT: Duration = Duration::from_secs(10);

/// Changes the microphone of a recording under way — held apart from the [`Recording`], so whoever
/// keeps that behind a lock need not hold it while a device opens.
#[derive(Clone)]
pub struct MicSwitch(Arc<Clock>, Channel);

impl MicSwitch {
    fn slot(&self) -> &Mutex<Option<SwitchRequest>> {
        match self.1 {
            Channel::Mic => &self.0.mic_switch,
            Channel::System => &self.0.system_switch,
        }
    }

    /// Goes on recording with `device` (`""` = the system's default) — a microphone, or for the
    /// system channel an output. Returns once it is the one being recorded, or with why it did not
    /// open — the recording then keeps the device it had. Blocking: a device takes a moment to open.
    pub fn to(&self, device: String) -> Result<(), String> {
        if self.0.stop.load(Ordering::SeqCst) {
            return Err("That meeting is not being recorded".into());
        }
        let (reply, answer) = std::sync::mpsc::channel();
        let id = SWITCH_IDS.fetch_add(1, Ordering::SeqCst);
        *self.slot().lock().unwrap_or_else(|p| p.into_inner()) = Some(SwitchRequest { id, device, reply });
        match answer.recv_timeout(SWITCH_WAIT) {
            Ok(result) => result,
            // Not taken (the recording stopped meanwhile), or a later request took its place.
            Err(_) => {
                let mut pending = self.slot().lock().unwrap_or_else(|p| p.into_inner());
                if pending.as_ref().is_some_and(|request| request.id == id) {
                    pending.take();
                }
                Err("The input could not be changed: the recording did not answer".into())
            }
        }
    }
}

impl Clock {
    /// Milliseconds of recording so far, pauses left out.
    fn active_ms(&self) -> i64 {
        let now = match *self.paused_at.lock().unwrap_or_else(|p| p.into_inner()) {
            Some(at) => at,
            None => Instant::now(),
        };
        now.duration_since(self.started).as_millis() as i64 - self.paused_total_ms.load(Ordering::SeqCst) as i64
    }
}

/// What the audio callback hands its thread.
#[derive(Default)]
struct Inbox {
    samples: Vec<f32>,
    last: Option<Instant>,
    /// Why the stream ended — a device lost, not a glitch.
    lost: Option<String>,
    /// Glitches since the thread last looked, and the last one's text.
    glitches: u64,
    glitch: Option<String>,
}

/// A meeting being recorded. Dropping it stops the recording (the pieces stay on disk).
pub struct Recording {
    clock: Arc<Clock>,
    threads: Vec<(Channel, JoinHandle<Result<usize, String>>)>,
}

/// What a finished recording wrote, per channel, in samples.
#[derive(Debug, Default, Clone)]
pub struct Written {
    pub mic: usize,
    pub system: Option<usize>,
}

impl Recording {
    pub fn pause(&self) {
        if !self.clock.paused.swap(true, Ordering::SeqCst) {
            *self.clock.paused_at.lock().unwrap_or_else(|p| p.into_inner()) = Some(Instant::now());
        }
    }

    pub fn resume(&self) {
        if self.clock.paused.swap(false, Ordering::SeqCst) {
            if let Some(at) = self.clock.paused_at.lock().unwrap_or_else(|p| p.into_inner()).take() {
                self.clock.paused_total_ms.fetch_add(at.elapsed().as_millis() as u64, Ordering::SeqCst);
            }
        }
    }

    pub fn paused(&self) -> bool {
        self.clock.paused.load(Ordering::SeqCst)
    }

    /// Milliseconds recorded so far.
    pub fn elapsed_ms(&self) -> i64 {
        self.clock.active_ms().max(0)
    }

    /// The handle that changes this recording's microphone.
    pub fn mic_switch(&self) -> MicSwitch {
        MicSwitch(self.clock.clone(), Channel::Mic)
    }

    /// The handle that changes which output is recorded as the call's side.
    pub fn output_switch(&self) -> MicSwitch {
        MicSwitch(self.clock.clone(), Channel::System)
    }

    /// Stops both channels, closes their last pieces, and says how much each wrote.
    pub fn stop(mut self) -> Result<Written, String> {
        self.finish()
    }

    fn finish(&mut self) -> Result<Written, String> {
        self.clock.stop.store(true, Ordering::SeqCst);
        let mut written = Written::default();
        let mut failure = None;
        let until = Instant::now() + STOP_WAIT;
        for (channel, thread) in self.threads.drain(..) {
            let Some(joined) = join_until(thread, until) else {
                // Stuck in the audio system: left to end on its own. Its closed pieces are on disk;
                // the one it was writing is lost.
                crate::applog::warn(&format!("meetings: the {} channel did not stop in time; leaving it behind", channel.as_str()));
                failure.get_or_insert_with(|| format!("The {} input did not stop in time", channel.as_str()));
                continue;
            };
            match joined.unwrap_or_else(|_| Err("A recording thread stopped unexpectedly".into())) {
                Ok(samples) => match channel {
                    Channel::Mic => written.mic = samples,
                    Channel::System => written.system = Some(samples),
                },
                Err(error) => failure = Some(error),
            }
        }
        match failure {
            Some(error) if written.mic == 0 => Err(error),
            _ => Ok(written),
        }
    }
}

/// Joins `thread` if it ends by `until`; `None` (and the thread left running) if it does not.
pub fn join_until<T>(thread: JoinHandle<T>, until: Instant) -> Option<std::thread::Result<T>> {
    while !thread.is_finished() {
        if Instant::now() >= until {
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    Some(thread.join())
}

impl Drop for Recording {
    fn drop(&mut self) {
        if !self.threads.is_empty() {
            let _ = self.finish();
        }
    }
}

/// Starts recording into `meeting`'s folder. `on_level` hears each channel's level about 25 times
/// a second; `live` receives the samples when the text is written as people speak. Returns once
/// every channel is actually running — or with why one could not start (`MIC_DENIED`,
/// `SYSTEM_AUDIO_DENIED`, …), having released whatever had opened.
pub fn start(
    meeting: &std::path::Path,
    sources: Sources,
    on_level: OnLevel,
    on_notice: OnNotice,
    live: Option<Sender<LiveAudio>>,
) -> Result<Recording, String> {
    let clock = Arc::new(Clock {
        started: Instant::now(),
        paused_total_ms: AtomicU64::new(0),
        paused_at: Mutex::new(None),
        paused: AtomicBool::new(false),
        stop: AtomicBool::new(false),
        mic_switch: Mutex::new(None),
        system_switch: Mutex::new(None),
    });
    let mut channels = vec![Channel::Mic];
    if sources.system {
        channels.push(Channel::System);
    }
    let mut threads = Vec::new();
    for channel in channels {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
        let writer = ChunkWriter::open(meeting, channel)?;
        let thread_clock = clock.clone();
        let on_level = on_level.clone();
        let on_notice = on_notice.clone();
        let live = live.clone();
        let device = match channel {
            Channel::Mic => sources.mic_device.clone(),
            Channel::System => sources.system_device.clone(),
        };
        let thread = std::thread::Builder::new()
            .name(format!("meeting-{}", channel.as_str()))
            .spawn(move || run_channel(channel, device, writer, thread_clock, on_level, on_notice, live, ready_tx))
            .map_err(|e| e.to_string())?;
        match ready_rx.recv() {
            Ok(Ok(())) => threads.push((channel, thread)),
            Ok(Err(error)) => {
                clock.stop.store(true, Ordering::SeqCst);
                let _ = thread.join();
                for (_, started) in threads {
                    let _ = started.join();
                }
                return Err(error);
            }
            Err(_) => {
                clock.stop.store(true, Ordering::SeqCst);
                return Err("A recording channel stopped before it started".into());
            }
        }
    }
    Ok(Recording { clock, threads })
}

/// An input heard and measured, not recorded — a meter before a meeting starts. Stops when dropped
/// (its thread lets the stream go within a tick).
pub struct Monitor {
    stop: Arc<AtomicBool>,
}

impl Drop for Monitor {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

/// Opens `channel` — microphone `device_id` (`""` = the default), or the computer's audio by
/// loopback — and reports its level about 25 times a second (the microphone's with its gain), or
/// once why it could not open (`MIC_DENIED`, `MIC_NONE`, `SYSTEM_AUDIO_DENIED`…) or was lost.
pub fn monitor(channel: Channel, device_id: String, on_level: impl Fn(Result<(f32, f32), String>) + Send + 'static) -> Monitor {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let spawned = std::thread::Builder::new().name(format!("meeting-monitor-{}", channel.as_str())).spawn(move || {
        if channel == Channel::Mic && crate::dictation::permission::request() == crate::dictation::permission::Permission::Denied {
            on_level(Err(MIC_DENIED.into()));
            return;
        }
        stream_health::enter_mta();
        let inbox = Arc::new(Mutex::new(Inbox::default()));
        let (stream, rate) = match open(channel, &device_id, inbox.clone()) {
            Ok(opened) => opened,
            Err(error) => {
                if !flag.load(Ordering::SeqCst) {
                    on_level(Err(error));
                }
                return;
            }
        };
        let mut resampler = Resampler::new(rate);
        let mut out = Vec::with_capacity(4096);
        while !flag.load(Ordering::SeqCst) {
            std::thread::sleep(TICK);
            // Stopped while asleep: say nothing more. A meeting starting is what stops a monitor, and
            // on Windows its own loopback invalidates this one's stream — a "lost" reported now would
            // be read as the meeting's system audio failing while it records fine.
            if flag.load(Ordering::SeqCst) {
                break;
            }
            let (raw, lost) = {
                let mut inbox = inbox.lock().unwrap_or_else(|p| p.into_inner());
                (std::mem::take(&mut inbox.samples), inbox.lost.take())
            };
            if let Some(error) = lost {
                on_level(Err(error));
                break;
            }
            out.clear();
            resampler.push(&raw, &mut out);
            if out.is_empty() {
                continue;
            }
            if channel == Channel::Mic {
                shape_mic(&mut out);
            }
            on_level(Ok((rms(&out), peak(&out))));
        }
        drop(stream);
    });
    if let Err(error) = spawned {
        crate::applog::warn(&format!("meetings: the microphone meter did not start: {error}"));
    }
    Monitor { stop }
}

fn describe(error: cpal::Error, channel: Channel) -> String {
    let text = error.to_string();
    let denied = error.kind() == cpal::ErrorKind::PermissionDenied || text.contains("0x80070005") || text.contains("E_ACCESSDENIED");
    match (channel, denied) {
        (Channel::Mic, true) => MIC_DENIED.to_string(),
        (Channel::System, true) => SYSTEM_DENIED.to_string(),
        (Channel::System, false) => format!("{SYSTEM_DENIED}: {text}"),
        (Channel::Mic, false) => text,
    }
}

/// One output, for the picker of what is recorded as the call's side. `id` is cpal's stable
/// `host:device` string — what `meetings_output_device` stores.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

/// Every output the system offers right now, the default flagged.
pub fn outputs() -> Vec<OutputDevice> {
    stream_health::enter_mta();
    let host = cpal::default_host();
    let default = host.default_output_device().and_then(|device| device.id().ok()).map(|id| id.to_string());
    let Ok(devices) = host.output_devices() else { return Vec::new() };
    devices
        .filter_map(|device| {
            let id = device.id().ok()?.to_string();
            let name = device.description().map(|about| about.name().to_string()).unwrap_or_else(|_| id.clone());
            Some(OutputDevice { is_default: default.as_deref() == Some(id.as_str()), id, name })
        })
        .collect()
}

/// The device a channel reads: the chosen microphone or output, or the system's default when none
/// was chosen or the chosen one is not plugged in.
fn device(host: &cpal::Host, channel: Channel, id: &str) -> Result<cpal::Device, String> {
    match channel {
        Channel::Mic => {
            let chosen = (!id.is_empty())
                .then(|| id.parse::<cpal::DeviceId>().ok().and_then(|parsed| host.device_by_id(&parsed)))
                .flatten();
            chosen.or_else(|| host.default_input_device()).ok_or_else(|| MIC_NONE.to_string())
        }
        Channel::System => {
            let chosen = (!id.is_empty())
                .then(|| id.parse::<cpal::DeviceId>().ok().and_then(|parsed| host.device_by_id(&parsed)))
                .flatten();
            chosen.or_else(|| host.default_output_device()).ok_or_else(|| format!("{SYSTEM_DENIED}: no output device"))
        }
    }
}

fn build<T>(device: &cpal::Device, config: cpal::StreamConfig, inbox: Arc<Mutex<Inbox>>, channel: Channel) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    let channels = usize::from(config.channels.max(1));
    let errors = inbox.clone();
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data: &[T], _| {
                let mut inbox = inbox.lock().unwrap_or_else(|p| p.into_inner());
                for frame in data.chunks(channels) {
                    inbox.samples.push(frame.iter().map(|v| v.to_sample::<f32>()).sum::<f32>() / frame.len() as f32);
                }
                inbox.last = Some(Instant::now());
            },
            // Runs on the audio thread: only noted here, logged (rate-limited) by the channel's.
            move |error: cpal::Error| {
                let mut inbox = errors.lock().unwrap_or_else(|p| p.into_inner());
                if stream_health::is_fatal(error.kind()) {
                    inbox.lost.get_or_insert_with(|| error.to_string());
                } else {
                    inbox.glitches += 1;
                    inbox.glitch = Some(error.to_string());
                }
            },
            None,
        )
        .map_err(|e| describe(e, channel))
}

/// Starts `device` as `channel`'s input: the stream and its rate.
fn start_on(device: &cpal::Device, channel: Channel, inbox: Arc<Mutex<Inbox>>) -> Result<(cpal::Stream, u32), String> {
    let supported = match channel {
        Channel::Mic => device.default_input_config(),
        Channel::System => device.default_output_config(),
    }
    .map_err(|e| describe(e, channel))?;
    let config = supported.config();
    let rate = config.sample_rate;
    let stream = match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(device, config, inbox, channel),
        SampleFormat::I16 => build::<i16>(device, config, inbox, channel),
        SampleFormat::U16 => build::<u16>(device, config, inbox, channel),
        SampleFormat::I32 => build::<i32>(device, config, inbox, channel),
        SampleFormat::I8 => build::<i8>(device, config, inbox, channel),
        SampleFormat::U8 => build::<u8>(device, config, inbox, channel),
        SampleFormat::F64 => build::<f64>(device, config, inbox, channel),
        other => Err(format!("The {} input delivers {other:?} samples, which cannot be read", channel.as_str())),
    }?;
    stream.play().map_err(|e| describe(e, channel))?;
    Ok((stream, rate))
}

/// Opens a channel's device and starts it: the stream and its rate. A default device that clashes
/// with this thread's COM apartment is opened again by its concrete id.
fn open(channel: Channel, id: &str, inbox: Arc<Mutex<Inbox>>) -> Result<(cpal::Stream, u32), String> {
    let host = cpal::default_host();
    let device = device(&host, channel, id)?;
    match start_on(&device, channel, inbox.clone()) {
        Err(error) if stream_health::is_apartment_clash(&error) => {
            let Some(concrete) = stream_health::concrete(&host, &device) else { return Err(error) };
            crate::applog::warn(&format!("meetings: {} input: {error}; opening the device by its id", channel.as_str()));
            start_on(&concrete, channel, inbox)
        }
        other => other,
    }
}

/// The system's default device for `channel` right now — what a channel that follows it compares.
fn default_id(channel: Channel) -> Option<cpal::DeviceId> {
    let host = cpal::default_host();
    match channel {
        Channel::Mic => host.default_input_device(),
        Channel::System => host.default_output_device(),
    }?
    .id()
    .ok()
}

/// Whether the device the user chose is plugged in now.
fn present(id: &str) -> bool {
    let host = cpal::default_host();
    id.parse::<cpal::DeviceId>().ok().is_some_and(|parsed| host.device_by_id(&parsed).is_some())
}

#[allow(clippy::too_many_arguments)]
fn run_channel(
    channel: Channel,
    device_id: String,
    mut writer: ChunkWriter,
    clock: Arc<Clock>,
    on_level: OnLevel,
    on_notice: OnNotice,
    live: Option<Sender<LiveAudio>>,
    ready: Sender<Result<(), String>>,
) -> Result<usize, String> {
    stream_health::enter_mta();
    let mut inbox = Arc::new(Mutex::new(Inbox::default()));
    let (opened, rate) = match open(channel, &device_id, inbox.clone()) {
        Ok(opened) => opened,
        Err(error) => {
            let _ = ready.send(Err(error));
            return Ok(0);
        }
    };
    let _ = ready.send(Ok(()));
    // `None` while a lost device has not come back: the clock pads the channel meanwhile.
    let mut stream = Some(opened);
    let mut stream_rate = rate;
    let mut resampler = Resampler::new(rate);
    let mut opened_at = Instant::now();
    let mut backoff = Backoff::new(REOPEN_FIRST, REOPEN_MAX);
    let mut retry_at = Instant::now();
    let mut glitch_log = LogGate::new(GLITCH_LOG_EVERY);
    let mut glitches_unlogged = 0u64;
    let mut reopen_log = LogGate::new(REOPEN_LOG_EVERY);
    let mut out = Vec::with_capacity(4096);
    // What the microphone left behind heard last, already at the recording's rate.
    let mut carried: Vec<f32> = Vec::new();
    let mut failure: Option<String> = None;
    // The device the user chose (`""`: the system's default, followed when it changes): a
    // microphone, or the output recorded as the call's side. A chosen one stays put.
    let mut choice = device_id;
    let follows_default = |choice: &str| choice.is_empty();
    let mut bound = if follows_default(&choice) { default_id(channel) } else { None };
    // A chosen device that was not plugged in when the stream opened: the default stands in, and the
    // chosen one takes over again as soon as it is back.
    let mut on_choice = follows_default(&choice) || present(&choice);
    let mut default_check = Instant::now() + DEFAULT_CHECK;
    while !clock.stop.load(Ordering::SeqCst) {
        std::thread::sleep(TICK);
        let asked = match channel {
            Channel::Mic => clock.mic_switch.lock().unwrap_or_else(|p| p.into_inner()).take(),
            Channel::System => clock.system_switch.lock().unwrap_or_else(|p| p.into_inner()).take(),
        };
        if let Some(SwitchRequest { device, reply, .. }) = asked {
            // The other microphone hears into an inbox of its own, so the two never mix; the one
            // in use goes on until that one runs.
            let fresh = Arc::new(Mutex::new(Inbox::default()));
            let chosen = device.clone();
            let result = open(channel, &device, fresh.clone()).map(|(switched, rate)| {
                drop(stream.take());
                let tail = std::mem::take(&mut inbox.lock().unwrap_or_else(|p| p.into_inner()).samples);
                resampler.push(&tail, &mut carried);
                inbox = fresh;
                stream = Some(switched);
                opened_at = Instant::now();
                backoff.reset();
                if rate != stream_rate {
                    stream_rate = rate;
                    resampler = Resampler::new(rate);
                }
                crate::applog::info(&format!("meetings: {} input changed, now at {rate} Hz", channel.as_str()));
            });
            match &result {
                Ok(()) => {
                    choice = chosen;
                    bound = if follows_default(&choice) { default_id(channel) } else { None };
                    on_choice = follows_default(&choice) || present(&choice);
                }
                Err(error) => {
                    crate::applog::warn(&format!("meetings: changing the {} input: {error}; keeping the one in use", channel.as_str()));
                }
            }
            let _ = reply.send(result);
        }
        // The system's default changed (a headset plugged in, the call moved to headphones): a
        // channel that follows it moves too, without a gap — the new one opens before the old goes.
        if Instant::now() >= default_check {
            default_check = Instant::now() + DEFAULT_CHECK;
            // Where to move, if anywhere: the new default for a channel that follows it, or the
            // chosen device for one that was standing in with the default until it came back.
            let target = if stream.is_none() {
                None
            } else if follows_default(&choice) {
                let current = default_id(channel);
                (current.is_some() && current != bound).then_some(current)
            } else if !on_choice && present(&choice) {
                Some(None)
            } else {
                None
            };
            if let Some(current) = target {
                {
                    let fresh = Arc::new(Mutex::new(Inbox::default()));
                    let wanted = if follows_default(&choice) { "" } else { choice.as_str() };
                    match open(channel, wanted, fresh.clone()) {
                        Ok((moved, rate)) => {
                            drop(stream.take());
                            let tail = std::mem::take(&mut inbox.lock().unwrap_or_else(|p| p.into_inner()).samples);
                            resampler.push(&tail, &mut carried);
                            inbox = fresh;
                            stream = Some(moved);
                            opened_at = Instant::now();
                            backoff.reset();
                            if rate != stream_rate {
                                stream_rate = rate;
                                resampler = Resampler::new(rate);
                            }
                            if follows_default(&choice) {
                                bound = current;
                                crate::applog::info(&format!("meetings: {} input followed the system's default, now at {rate} Hz", channel.as_str()));
                            } else {
                                on_choice = true;
                                crate::applog::info(&format!("meetings: {} input is back on the chosen device, at {rate} Hz", channel.as_str()));
                            }
                            on_notice(channel, "changed");
                        }
                        Err(error) => {
                            if let Some(held) = reopen_log.allow(Instant::now()) {
                                crate::applog::warn(&format!(
                                    "meetings: following the default {} device: {error}; keeping the one in use{}",
                                    channel.as_str(),
                                    stream_health::more(held)
                                ));
                            }
                        }
                    }
                }
            }
        }
        let (raw, last, lost, glitches, glitch) = {
            let mut inbox = inbox.lock().unwrap_or_else(|p| p.into_inner());
            (
                std::mem::take(&mut inbox.samples),
                inbox.last,
                inbox.lost.take(),
                std::mem::take(&mut inbox.glitches),
                inbox.glitch.take(),
            )
        };
        let now = Instant::now();
        // A microphone that stopped delivering — a device that went quiet without saying so.
        let lost = lost.or_else(|| {
            let stalled = channel == Channel::Mic
                && stream.is_some()
                && !clock.paused.load(Ordering::SeqCst)
                && last.map_or(opened_at.elapsed(), |at| at.elapsed()) >= MIC_STALL;
            stalled.then(|| format!("no audio for {} s", MIC_STALL.as_secs()))
        });
        if glitches > 0 {
            glitches_unlogged += glitches;
            if glitch_log.allow(now).is_some() {
                let text = glitch.unwrap_or_default();
                crate::applog::warn(&format!("meetings: {} stream: {text} ×{glitches_unlogged} (not fatal, still recording)", channel.as_str()));
                glitches_unlogged = 0;
            }
        }
        if let (Some(error), true) = (lost, stream.is_some()) {
            // The device went away: let the stream go — and anything it reported on its way out —
            // and try the system's default after a wait.
            stream = None;
            inbox.lock().unwrap_or_else(|p| p.into_inner()).lost = None;
            if opened_at.elapsed() >= HEALTHY {
                backoff.reset();
            }
            let wait = backoff.next_wait();
            retry_at = now + wait;
            crate::applog::warn(&format!("meetings: {} input lost: {error}; reopening in {} s", channel.as_str(), wait.as_secs()));
            on_notice(channel, "lost");
        }
        if stream.is_none() && now >= retry_at {
            // The device the user chose first — the default only when it is not there.
            let wanted = choice.as_str();
            // A fresh inbox: what the lost stream left in the old one is not this one's.
            inbox = Arc::new(Mutex::new(Inbox::default()));
            match open(channel, wanted, inbox.clone()) {
                Ok((reopened, rate)) => {
                    crate::applog::info(&format!("meetings: {} input reopened at {rate} Hz", channel.as_str()));
                    on_notice(channel, "back");
                    if follows_default(&choice) {
                        bound = default_id(channel);
                    } else {
                        on_choice = present(&choice);
                    }
                    stream = Some(reopened);
                    opened_at = Instant::now();
                    if rate != stream_rate {
                        stream_rate = rate;
                        resampler = Resampler::new(rate);
                    }
                }
                Err(error) => {
                    let wait = backoff.next_wait();
                    retry_at = now + wait;
                    if let Some(held) = reopen_log.allow(now) {
                        crate::applog::warn(&format!(
                            "meetings: reopening {}: {error}; next try in {} s{}",
                            channel.as_str(),
                            wait.as_secs(),
                            stream_health::more(held)
                        ));
                    }
                }
            }
        }
        out.clear();
        out.append(&mut carried);
        resampler.push(&raw, &mut out);
        if channel == Channel::Mic {
            shape_mic(&mut out);
        }
        if clock.paused.load(Ordering::SeqCst) {
            continue;
        }
        // Behind the clock and hearing nothing: silence up to where the clock is.
        let expected = clock.active_ms() * PER_MS;
        let have = (writer.total + out.len()) as i64;
        let quiet = last.is_none_or(|at| at.elapsed() >= QUIET_PAD);
        if quiet && expected - have > LAG_TOLERANCE_MS * PER_MS {
            let missing = (expected - have - 100 * PER_MS).max(0) as usize;
            out.extend(std::iter::repeat_n(0.0, missing));
        }
        if out.is_empty() {
            continue;
        }
        on_level(channel, rms(&out), peak(&out));
        if let Err(error) = writer.push(&out) {
            failure = Some(error);
            break;
        }
        if let Some(live) = &live {
            let _ = live.send(LiveAudio { channel, samples: out.clone() });
        }
    }
    drop(stream);
    if glitches_unlogged > 0 {
        crate::applog::warn(&format!("meetings: {} stream: ×{glitches_unlogged} more under/overruns", channel.as_str()));
    }
    let total = writer.finish()?;
    if let Some(error) = failure {
        crate::applog::warn(&format!("meetings: {} channel stopped: {error}", channel.as_str()));
    }
    Ok(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gain_scales_and_clips_like_a_real_one() {
        let mut samples = vec![0.1, -0.3, 0.6, -0.9];
        apply_gain(&mut samples, 2.0);
        assert_eq!(samples, vec![0.2, -0.6, 1.0, -1.0]);
        assert_eq!(peak(&samples), 1.0);
        let mut quiet = vec![0.5];
        apply_gain(&mut quiet, 0.25);
        assert_eq!(quiet, vec![0.125]);
        set_mic_gain(99.0);
        assert_eq!(mic_gain(), GAIN_MAX);
        set_mic_gain(f32::NAN);
        assert_eq!(mic_gain(), 1.0);
    }

    fn idle_clock() -> Arc<Clock> {
        Arc::new(Clock {
            started: Instant::now(),
            paused_total_ms: AtomicU64::new(0),
            paused_at: Mutex::new(None),
            paused: AtomicBool::new(false),
            stop: AtomicBool::new(false),
            mic_switch: Mutex::new(None),
            system_switch: Mutex::new(None),
        })
    }

    /// The microphone's thread, played by the test: takes what is asked and answers it.
    fn answer(clock: Arc<Clock>, with: Result<(), String>) -> JoinHandle<String> {
        std::thread::spawn(move || loop {
            if let Some(request) = clock.mic_switch.lock().unwrap().take() {
                let _ = request.reply.send(with);
                return request.device;
            }
            std::thread::sleep(Duration::from_millis(5));
        })
    }

    #[test]
    fn another_microphone_is_asked_of_the_thread_and_its_answer_comes_back() {
        let clock = idle_clock();
        let switch = MicSwitch(clock.clone(), Channel::Mic);
        let thread = answer(clock.clone(), Ok(()));
        assert_eq!(switch.to("headset".into()), Ok(()));
        assert_eq!(thread.join().unwrap(), "headset");
        // One that does not open says why, and nothing is left waiting.
        let thread = answer(clock.clone(), Err(MIC_NONE.into()));
        assert_eq!(switch.to(String::new()), Err(MIC_NONE.to_string()));
        thread.join().unwrap();
        assert!(clock.mic_switch.lock().unwrap().is_none());
    }

    #[test]
    fn a_recording_that_stopped_changes_no_microphone() {
        let clock = idle_clock();
        clock.stop.store(true, Ordering::SeqCst);
        assert!(MicSwitch(clock.clone(), Channel::Mic).to("headset".into()).is_err());
        assert!(clock.mic_switch.lock().unwrap().is_none());
    }

    #[test]
    fn a_request_replaced_by_a_later_one_leaves_the_later_one_waiting() {
        let clock = idle_clock();
        let first = MicSwitch(clock.clone(), Channel::Mic);
        let waiting = std::thread::spawn(move || first.to("one".into()));
        while clock.mic_switch.lock().unwrap().is_none() {
            std::thread::sleep(Duration::from_millis(5));
        }
        // The later request takes the first one's place: the first hears at once that it lost it.
        let (reply, answer) = std::sync::mpsc::channel();
        *clock.mic_switch.lock().unwrap() = Some(SwitchRequest { id: u64::MAX, device: "two".into(), reply });
        assert!(waiting.join().unwrap().is_err());
        let pending = clock.mic_switch.lock().unwrap().take().expect("the later request is still there");
        assert_eq!(pending.device, "two");
        drop(answer);
    }

    /// Records three seconds from this machine's default microphone (and the computer's audio with
    /// `CODEFLOW_TEST_RECORD=system`) into a scratch meeting folder. Only where the microphone is
    /// already granted to whatever runs the test: `CODEFLOW_TEST_RECORD=mic cargo test --lib
    /// meetings::recorder -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn records_the_microphone_into_pieces_on_the_clock() {
        let Ok(which) = std::env::var("CODEFLOW_TEST_RECORD") else { return };
        let dir = std::env::temp_dir().join(format!("cf-meeting-rec-{}", uuid::Uuid::new_v4()));
        let levels = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = levels.clone();
        let on_level: OnLevel = Arc::new(move |_, _, _| {
            counted.fetch_add(1, Ordering::Relaxed);
        });
        let recording = start(&dir, Sources { mic_device: String::new(), system_device: String::new(), system: which == "system" }, on_level, Arc::new(|_, _| {}), None).expect("the inputs open");
        std::thread::sleep(Duration::from_millis(1_500));
        recording.pause();
        std::thread::sleep(Duration::from_millis(700));
        recording.resume();
        std::thread::sleep(Duration::from_millis(1_500));
        let written = recording.stop().unwrap();
        let mic_ms = super::super::audio::channel_ms(&dir, Channel::Mic);
        eprintln!("written {written:?}, mic {mic_ms} ms, levels {}", levels.load(Ordering::Relaxed));
        // Three seconds of recording; the 0.7 s pause is not on the timeline.
        assert!((2_700..=3_400).contains(&mic_ms), "{mic_ms}");
        if which == "system" {
            let system_ms = super::super::audio::channel_ms(&dir, Channel::System);
            eprintln!("system {system_ms} ms");
            assert!((mic_ms - system_ms).abs() < 600, "the channels keep the same clock: {mic_ms} vs {system_ms}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
