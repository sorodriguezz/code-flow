import { Database, RadioTower } from "lucide-react";
import { Segmented } from "../common/Segmented";
import { useT } from "../../state/languageStore";
import { useUiStore, type DatabasePart } from "../../state/uiStore";

/**
 * «Datos | Mensajería» — the switch at the head of the explorer in «Bases de datos».
 *
 * The broker explorer was first given a rail icon of its own; the person it was built for asked
 * for it inside an app that already existed instead (2026-12-05). This is the whole of that move:
 * the data sources and the brokers are two halves of one app, and both explorers wear the same
 * switch in the same place, so going to the brokers and coming back is one press either way.
 */
export function DataPartSwitch() {
  const t = useT();
  const part = useUiStore((s) => s.databasePart);
  const setPart = useUiStore((s) => s.setDatabasePart);
  return (
    <div className="shrink-0 px-2 pt-2" data-tour="db-part-switch">
      <Segmented<DatabasePart>
        full
        size="sm"
        layoutId="cf-db-part"
        ariaLabel={t("tabbar.databases")}
        value={part}
        onChange={setPart}
        options={[
          { value: "data", label: t("db.part.data"), icon: Database, title: t("tabbar.databasesDescription") },
          { value: "messaging", label: t("tabbar.messaging"), icon: RadioTower, title: t("tabbar.messagingDescription") },
        ]}
      />
    </div>
  );
}
