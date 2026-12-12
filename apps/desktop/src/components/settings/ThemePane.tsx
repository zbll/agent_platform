import { Check, Monitor, Moon, Sun } from "lucide-react";
import type { ThemePreference } from "@/hooks/useTheme";
import { cn } from "@/lib/utils";

const OPTIONS: {
  value: ThemePreference;
  label: string;
  description: string;
  icon: typeof Monitor;
}[] = [
  { value: "system", label: "跟随系统", description: "随系统外观自动切换", icon: Monitor },
  { value: "light", label: "浅色", description: "始终使用浅色界面", icon: Sun },
  { value: "dark", label: "深色", description: "始终使用深色界面", icon: Moon },
];

/**
 * 外观面板：主题偏好三选一，点击即时生效。
 */
export function ThemePane({
  theme,
  onChange,
}: {
  theme: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}) {
  return (
    <div className="space-y-2">
      <p className="text-[11px] text-muted-foreground">选择界面主题，切换即时生效。</p>
      {OPTIONS.map((o) => {
        const Icon = o.icon;
        const active = theme === o.value;
        return (
          <button
            key={o.value}
            type="button"
            onClick={() => onChange(o.value)}
            aria-pressed={active}
            className={cn(
              "flex w-full items-center gap-3 rounded-md border p-2.5 text-left",
              active ? "border-primary/50 bg-accent/40" : "hover:bg-accent/40",
            )}
          >
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{o.label}</span>
              <span className="block truncate text-[11px] text-muted-foreground">{o.description}</span>
            </span>
            {active && <Check className="size-4 shrink-0 text-primary" />}
          </button>
        );
      })}
    </div>
  );
}
