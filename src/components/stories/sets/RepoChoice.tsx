import { Checkbox } from "../../common/Checkbox";
import type { Project } from "../../../types/domain";

/** The workspace's repositories, each ticked or not: few enough to read at a glance. */
export function RepoChoice({
  repos,
  chosen,
  disabled = false,
  onChange,
}: {
  repos: Project[];
  chosen: string[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {repos.map((repo) => {
        const on = chosen.includes(repo.id);
        return (
          <label
            key={repo.id}
            className={`flex h-7 max-w-full cursor-pointer items-center gap-2 rounded-md px-2 text-[12.5px] transition-colors duration-100 ${
              on
                ? "bg-[var(--cf-accent-soft)] text-[var(--cf-text)]"
                : "text-[var(--cf-text-muted)] shadow-[inset_0_0_0_1px_var(--cf-border)] hover:bg-[var(--cf-hover)] hover:text-[var(--cf-text)]"
            } ${disabled ? "pointer-events-none opacity-60" : ""}`}
          >
            <Checkbox
              checked={on}
              disabled={disabled}
              onChange={() => onChange(on ? chosen.filter((id) => id !== repo.id) : [...chosen, repo.id])}
            />
            <span className="min-w-0 truncate">{repo.name}</span>
          </label>
        );
      })}
    </div>
  );
}
