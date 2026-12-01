import { Info } from "lucide-react";
import type { ReactNode } from "react";

import { CardTitle } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * 卡片标题 + 一枚「i」说明角标 +（可选的）右侧图形预览。
 *
 * 设置页与监控页的卡片原来各带一段两三行的说明文字，整页看下来几乎全是字。
 * 说明本身有用（原理、边界条件、踩过的坑），但不该占版面：收进角标，
 * 鼠标悬停 / 键盘聚焦才展开，版面只留标题、控件和图形。
 */
export function CardTitleWithHint({
  title,
  hint,
  action,
  className,
}: {
  title: string;
  /** 悬停展开的说明；不传就不画角标。 */
  hint?: ReactNode;
  /** 右侧的图形预览（小窗模型、壁纸缩略图之类）。 */
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <CardTitle className={cn("min-w-0", className)}>{title}</CardTitle>
        {hint ? (
          <TooltipProvider delayDuration={120}>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`${title} 说明`}
                  className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-brand/40 focus-visible:outline-none"
                >
                  <Info className="size-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                align="start"
                sideOffset={6}
                className="max-w-[19rem] rounded-lg text-[0.6875rem] leading-relaxed"
              >
                {hint}
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
