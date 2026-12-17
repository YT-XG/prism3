import type { ReactNode } from "react";

import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/utils";

/** 卡片内容底部的「查看全部」入口。 */
export function HomeCardLink({
  children,
  onClick,
  ariaLabel,
}: {
  children: ReactNode;
  onClick: () => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className="inline-flex items-center gap-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      {children}
      <ChevronRight className="size-3" aria-hidden="true" />
    </button>
  );
}

/** 卡片内的弱化空状态 / 说明文字。 */
export function HomeCardHint({ children }: { children: ReactNode }) {
  return <p className="py-2 text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

/** 细进度条：用 `transform` 走合成器，避免每秒轮询引发布局重排。 */
export function HomeBar({
  percent,
  warn = false,
}: {
  percent: number;
  warn?: boolean;
}) {
  const value = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={cn(
          "h-full origin-left rounded-full transition-transform duration-500 ease-out",
          warn
            ? "bg-[linear-gradient(90deg,#f59e0b,#ef4444)]"
            : "bg-[linear-gradient(90deg,var(--brand-600),var(--brand))]",
        )}
        style={{ transform: `scaleX(${value / 100})` }}
      />
    </div>
  );
}