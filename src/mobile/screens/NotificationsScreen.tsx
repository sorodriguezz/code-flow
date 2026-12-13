import { useEffect } from "react";
import { AlertTriangle, Bell, CheckCircle2, CircleAlert, Info, XCircle } from "lucide-react";
import { t } from "../i18n";
import { useMobileStore } from "../store";
import { rpc } from "../transport";
import { since } from "../time";
import { PushBar } from "../ui/AppBar";
import { Screen } from "../ui/Screen";
import { Card, Divider, Row, Section } from "../ui/List";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/Feedback";
import type { RemoteNotice } from "../../types/domain";

/**
 * The desktop's notification centre, read from a phone — and answered, for what is waiting on the
 * user.
 *
 * The same entries the bell at the desk lists, as the desktop's main window last published them
 * (`remotectl_publish_notifications`), so already in the desk's language. Rows waiting on the user
 * (an approval, a gate) come first, with the buttons the desk published for them: pressing one runs
 * `notification_act`, which only accepts a button the desk itself put on that row. Saved credentials
 * and multiple-choice questions publish no buttons — those are answered at the desk. A read-only
 * phone sees the rows and no buttons.
 */

function StatusIcon({ status }: { status: RemoteNotice["status"] }) {
  if (status === "success") return <CheckCircle2 size={16} className="text-[var(--cf-success-text)]" aria-hidden />;
  if (status === "error") return <XCircle size={16} className="text-[var(--cf-danger-text)]" aria-hidden />;
  if (status === "warning") return <AlertTriangle size={16} className="text-[var(--cf-warning-text,var(--cf-warning))]" aria-hidden />;
  if (status === "action") return <CircleAlert size={16} className="text-[var(--cf-accent)]" aria-hidden />;
  return <Info size={16} className="text-[var(--cf-text-muted)]" aria-hidden />;
}

export function NotificationsScreen() {
  const notices = useMobileStore((s) => s.notices);
  const seenAt = useMobileStore((s) => s.noticesSeenAt);
  const workspaces = useMobileStore((s) => s.workspaces);
  const workspaceId = useMobileStore((s) => s.workspaceId);
  const refresh = useMobileStore((s) => s.refreshNotices);
  const markSeen = useMobileStore((s) => s.markNoticesSeen);
  const run = useMobileStore((s) => s.run);
  const readOnly = useMobileStore((s) => s.readOnly);
  const busy = useMobileStore((s) => s.busy.chains);

  // Marked seen on the way *out*, as the desk's panel does: while the list is open, what was new
  // stays marked, so it can still be told apart from what was already read.
  useEffect(() => {
    void refresh();
    return () => markSeen();
  }, [refresh, markSeen]);

  /** The workspace an entry belongs to, named only when it is not the one this phone is on. */
  const elsewhere = (id: string | null) =>
    id && id !== workspaceId ? (workspaces.find((w) => w.id === id)?.name ?? null) : null;

  const waiting = notices.filter((notice) => notice.status === "action" && !notice.resolved);
  const history = notices.filter((notice) => !(notice.status === "action" && !notice.resolved));

  const press = (notice: RemoteNotice, index: number) =>
    void run(
      async () => {
        await rpc<unknown>("notification_act", { noticeId: notice.id, index });
        await refresh();
      },
      "chains",
    );

  const subtitle = (notice: RemoteNotice) =>
    [notice.detail, notice.source, elsewhere(notice.workspaceId), since(notice.finishedAt / 1000)].filter(Boolean).join(" · ");

  return (
    <Screen bar={<PushBar title={t("notices.title")} />} onRefresh={refresh}>
      {notices.length === 0 ? (
        <EmptyState icon={<Bell size={26} aria-hidden />} title={t("notices.none")} />
      ) : (
        <>
          {waiting.length > 0 && (
            <Section title={t("notices.needsYou")}>
              <Card>
                {waiting.map((notice, index) => (
                  <div key={notice.id}>
                    {index > 0 && <Divider inset />}
                    <Row leading={<StatusIcon status={notice.status} />} title={notice.title} subtitle={subtitle(notice)} />
                    <div className="flex flex-wrap gap-2 px-4 pb-3">
                      {readOnly ? (
                        <p className="text-[13px] text-[var(--cf-text-muted)]">{t("notices.readOnlyHint")}</p>
                      ) : (notice.actions ?? []).length === 0 ? (
                        <p className="text-[13px] text-[var(--cf-text-muted)]">{t("notices.desktopOnly")}</p>
                      ) : (
                        (notice.actions ?? []).map((action, at) => (
                          <Button
                            key={`${action.kind}-${at}`}
                            variant={action.approve ? "primary" : "secondary"}
                            disabled={busy}
                            onClick={() => press(notice, at)}
                          >
                            {action.label}
                          </Button>
                        ))
                      )}
                    </div>
                  </div>
                ))}
              </Card>
            </Section>
          )}
          {history.length > 0 && (
            <Section title={waiting.length > 0 ? t("notices.history") : undefined}>
              <Card>
                {history.map((notice, index) => (
                  <div key={notice.id} className={notice.finishedAt > seenAt ? "bg-[var(--cf-accent-soft)]" : ""}>
                    {index > 0 && <Divider inset />}
                    <Row
                      leading={<StatusIcon status={notice.status} />}
                      title={(notice.count ?? 1) > 1 ? `${notice.title} ×${notice.count}` : notice.title}
                      subtitle={notice.resolved ? `${t("notices.done")} · ${subtitle(notice)}` : subtitle(notice)}
                    />
                  </div>
                ))}
              </Card>
            </Section>
          )}
        </>
      )}
    </Screen>
  );
}
