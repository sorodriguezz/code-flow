const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const run = require('./_harness.cjs');

const TESTS = `
#[cfg(test)]
mod hdp_tests {
    use super::*;
    use std::sync::{Arc, Barrier};
    use std::thread;

    #[test]
    fn sequential_semantics() {
        let bank = Bank::new(&[100, 50, 0]);
        assert_eq!(bank.transfer(0, 1, 30), Ok(()));
        assert_eq!(bank.balance(0), Some(70));
        assert_eq!(bank.balance(1), Some(80));
        assert_eq!(bank.transfer(2, 0, 1), Err(TransferError::Insufficient));
        assert_eq!(bank.balance(2), Some(0));
        assert_eq!(bank.balance(0), Some(70));
        assert_eq!(bank.transfer(0, 9, 1), Err(TransferError::NoSuchAccount));
        assert_eq!(bank.transfer(9, 0, 1), Err(TransferError::NoSuchAccount));
        assert_eq!(bank.transfer(1, 1, 1000), Ok(()));
        assert_eq!(bank.balance(1), Some(80));
        assert_eq!(bank.transfer(1, 0, 80), Ok(()));
        assert_eq!(bank.total(), 150);
    }

    #[test]
    fn never_negative_and_conserved() {
        let bank = Arc::new(Bank::new(&[5000, 0, 7]));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let b = Arc::clone(&bank);
            handles.push(thread::spawn(move || {
                let mut ok = 0i64;
                for _ in 0..3000 {
                    if b.transfer(0, 1, 1).is_ok() { ok += 1; }
                    assert!(b.balance(0).unwrap() >= 0);
                }
                ok
            }));
        }
        let moved: i64 = handles.into_iter().map(|h| h.join().unwrap()).sum();
        assert_eq!(moved, 5000);
        assert_eq!(bank.balance(0), Some(0));
        assert_eq!(bank.balance(1), Some(5000));
        assert_eq!(bank.total(), 5007);
    }

    #[test]
    fn opposite_transfers_complete() {
        let bank = Arc::new(Bank::new(&[1_000_000, 1_000_000]));
        let barrier = Arc::new(Barrier::new(2));
        let mut handles = Vec::new();
        for dir in 0..2usize {
            let b = Arc::clone(&bank);
            let gate = Arc::clone(&barrier);
            handles.push(thread::spawn(move || {
                gate.wait();
                for _ in 0..50_000 {
                    b.transfer(dir, 1 - dir, 1).unwrap();
                }
            }));
        }
        for h in handles { h.join().unwrap(); }
        assert_eq!(bank.total(), 2_000_000);
    }

    #[test]
    fn total_is_consistent_snapshot() {
        let bank = Arc::new(Bank::new(&[1_000_000, 0]));
        let writer = {
            let b = Arc::clone(&bank);
            thread::spawn(move || {
                for _ in 0..200_000 { b.transfer(0, 1, 1).unwrap(); }
            })
        };
        let mut seen = Vec::new();
        for _ in 0..20_000 { seen.push(bank.total()); }
        writer.join().unwrap();
        assert!(seen.iter().all(|t| *t == 1_000_000), "saw an inconsistent total");
    }
}
`;

const NAMES = ['sequential_semantics', 'never_negative_and_conserved', 'opposite_transfers_complete', 'total_is_consistent_snapshot'];
const KEYS = {
  'sequential-semantics': NAMES[0], 'never-negative-and-conserved': NAMES[1],
  'opposite-transfers-complete': NAMES[2], 'total-is-consistent-snapshot': NAMES[3],
};

let build = { ok: false, bin: '' };
try {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hdp-rs-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'lib.rs'), fs.readFileSync(path.join(process.cwd(), 'src', 'lib.rs'), 'utf8') + TESTS);
  const bin = path.join(dir, 'bank_tests');
  const compiled = spawnSync('rustc', ['--edition', '2021', '--test', 'src/lib.rs', '-o', bin], { cwd: dir, encoding: 'utf8', timeout: 12000 });
  build = { ok: compiled.status === 0, bin };
} catch {}

function runOne(name) {
  assert.ok(build.ok, 'does not compile');
  const out = spawnSync(build.bin, ['--exact', `hdp_tests::${name}`, '--test-threads=1'], { encoding: 'utf8', timeout: 4000, killSignal: 'SIGKILL' });
  assert.equal(out.status, 0, `${name}: ${out.error ? 'timeout' : out.stdout.slice(-300)}`);
  assert.match(out.stdout, /1 passed/);
}
run(Object.fromEntries(Object.entries(KEYS).map(([invariant, name]) => [invariant, async () => runOne(name)])));
