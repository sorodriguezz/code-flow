import { Filter, FilterX, PencilLine, X } from "lucide-react";
import type { MenuItem } from "../common/ContextMenu";
import type { TranslationKey } from "../../lib/i18n/translations";
import { columnValues, isComparable, isNumericType, shortValue, type ValueFilter } from "../../lib/db/valueFilter";
import { useT } from "../../state/languageStore";

type Translate = (key: TranslationKey, params?: Record<string, string>) => string;

/** Dates compare too: «después de» is the question a date column is usually asked. */
const isDate = (type: string) => /^(?:date|time|smalldatetime)/i.test(type.trim());

/** Filters made from the value under the pointer. */
export function valueFilterItems(
  target: { column: string; type: string; value: string | null },
  onAdd: (filter: ValueFilter) => void,
  t: Translate,
): MenuItem[] {
  const { column, type, value } = target;
  const add = (op: ValueFilter["op"], of: string | null = value) => () => onAdd({ column, type, op, value: of });
  if (value === null) {
    return [
      { label: t("db.filterOnlyNull"), icon: Filter, onClick: add("null", null) },
      { label: t("db.filterNotNull"), icon: FilterX, onClick: add("notNull", null) },
    ];
  }
  if (!isComparable(type)) return [{ label: t("db.filterNotNull"), icon: Filter, onClick: add("notNull", null) }];
  const short = shortValue(value);
  return [
    { label: t("db.filterOnly", { value: short }), icon: Filter, onClick: add("eq") },
    { label: t("db.filterExcept", { value: short }), icon: FilterX, onClick: add("ne") },
    ...(isNumericType(type) || isDate(type)
      ? [
          { label: t("db.filterGreater", { value: short }), onClick: add("gt") },
          { label: t("db.filterLess", { value: short }), onClick: add("lt") },
        ]
      : []),
  ];
}

/** Filters offered from a column's header: the values on this page, or the box to write one. */
export function headerFilterItems(
  target: { column: string; type: string; index: number; rows: readonly (string | null)[][]; active: boolean },
  act: { add: (filter: ValueFilter) => void; clear: () => void; write: () => void },
  t: Translate,
): MenuItem[] {
  const { column, type, index, rows, active } = target;
  const found = index >= 0 ? columnValues(rows, index) : { values: [], more: false };
  // A column with a different value on every row would fill the menu with noise; there it is written.
  const listed = isComparable(type) && !found.more ? found.values : [];
  return [
    ...listed.map(({ value, count }) => ({
      label: `${shortValue(value)} · ${count.toLocaleString()}`,
      onClick: () => act.add({ column, type, op: value === null ? "null" : "eq", value }),
    })),
    { label: t("db.filterWrite"), icon: PencilLine, separated: listed.length > 0, onClick: act.write },
    ...(active ? [{ label: t("db.chipRemove"), icon: FilterX, onClick: act.clear }] : []),
  ];
}

/** The value filters in force, each with its way out. */
export function FilterChips({ filters, onRemove }: { filters: readonly ValueFilter[]; onRemove: (index: number) => void }) {
  const t = useT();
  return (
    <div className="flex flex-wrap items-center gap-1.5 px-2 pt-1.5">
      {filters.map((filter, index) => {
        const plain = filter.op === "null" || filter.op === "notNull";
        return (
          <span
            key={`${filter.column}-${filter.op}`}
            title={plain ? undefined : (filter.value ?? "NULL")}
            className="flex max-w-full items-center gap-1 rounded-full border border-[color-mix(in_oklab,var(--cf-accent)_35%,var(--cf-border))] bg-[var(--cf-accent-soft)] py-[1px] pl-2.5 pr-1 text-[11.5px] text-[var(--cf-text)]"
          >
            <span className="min-w-0 truncate">
              <b className="font-semibold">{filter.column}</b> {t(`db.chip.${filter.op}`)}
              {!plain && <span className="font-mono"> {shortValue(filter.value, 40)}</span>}
            </span>
            <button
              type="button"
              onClick={() => onRemove(index)}
              title={t("db.chipRemove")}
              aria-label={t("db.chipRemove")}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[var(--cf-text-muted)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            >
              <X size={11} />
            </button>
          </span>
        );
      })}
    </div>
  );
}
