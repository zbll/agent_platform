import { Check, Monitor, Moon, Sun } from "lucide-react";
import type { ThemePreference } from "@/hooks/useTheme";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface ThemeMenuProps {
  theme: ThemePreference;
  onChange: (theme: ThemePreference) => void;
}

/**
 * 主题切换菜单：浅色 / 深色 / 跟随系统。
 */
export function ThemeMenu({ theme, onChange }: ThemeMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="size-6" aria-label="切换主题" title="主题">
          {theme === "dark" ? (
            <Moon className="size-3.5" />
          ) : theme === "light" ? (
            <Sun className="size-3.5" />
          ) : (
            <Monitor className="size-3.5" />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-32">
        <DropdownMenuItem onSelect={() => onChange("system")}>
          <Monitor />
          跟随系统
          {theme === "system" && <Check className="ml-auto size-3.5" />}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChange("light")}>
          <Sun />
          浅色
          {theme === "light" && <Check className="ml-auto size-3.5" />}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChange("dark")}>
          <Moon />
          深色
          {theme === "dark" && <Check className="ml-auto size-3.5" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
