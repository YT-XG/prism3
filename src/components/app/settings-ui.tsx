import type { ReactNode } from "react";

import { Info, type LucideIcon } from "lucide-react";

import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/**
 * 设置页的重做版基础件：统一卡片壳、设置行与行组。
 *
 * 旧版把每项设置都塞进一个带边框的小盒子、卡片只占左半边，页面显得又空又碎；
 * 新版改成左侧分区导航 + 右侧卡片组：每张卡片 = 图标块 + 标题 + 一句说明，
 * 卡片内部是「图标 + 标题/描述 + 控件」的分隔行，整张卡的信息层级只有三层。
 */

interface SettingsCardProps {
  icon: LucideIcon;
  title: string;
  /** 标题下方的一句话说明（常驻显示，解释这组设置是做什么的）。 */
  description?: ReactNode;
  /** 标题旁「i」角标里的详细说明（原理、边界条件、踩坑记录）。 */
  hint?: ReactNode;
  /** 标题右侧的附加物（版本号、当前值徽标等）。 */
  action?: ReactNode;
  children?: ReactNode;
  className?: string;
}

/** 设置卡片外壳：圆角描边 + 轻投影，不抢内容。 */
export function SettingsCard({
  icon: Icon,
  title,
  description,
  hint,
  action,
  children,
  className,
}: SettingsCardProps) {
  return (
    <section
      className={cn(
        "overflow-hidden rounded-2xl border border-border/60 bg-background/55 shadow-[0_1px_2px_rgba(16,40,80,0.03)] dark:bg-background/35",
        className,
      )}
    >
      <header className="flex items-start gap-3 px-4 pt-3.5 pb-3">
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"
          aria-hidden
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h3 className="font-heading text-[13.5px] leading-snug font-semibold tracking-tight text-foreground">
              {title}
            </h3>
            {hint ? <HintDot title={title} hint={hint} /> : null}
          </div>
          {description ? (
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/** 标题旁的「i」角标：悬停 / 键盘聚焦时展开完整说明。 */
function HintDot({ title, hint }: { title: string; hint: ReactNode }) {
  return (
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
          className="max-w-[19rem] rounded-lg text-xs leading-relaxed"
        >
          {hint}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

interface SettingRowProps {
  /** 左侧小图标块（可选；整组都有图标时更整齐）。 */
  icon?: LucideIcon;
  label: string;
  description?: ReactNode;
  /** 关联的控件 id（让点击标题也能切换开关）。 */
  htmlFor?: string;
  /** 右侧控件区。 */
  children?: ReactNode;
  className?: string;
}

/** 卡片内的一行设置：图标 + 标题/描述 + 右侧控件。 */
export function SettingRow({
  icon: Icon,
  label,
  description,
  htmlFor,
  children,
  className,
}: SettingRowProps) {
  return (
    <div
      className={cn(
        "flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/25",
        className,
      )}
    >
      {Icon ? (
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground"
          aria-hidden
        >
          <Icon className="size-4" />
        </span>
      ) : null}
      <div className="min-w-0 flex-1">
        <Label htmlFor={htmlFor} className="text-[13px] leading-snug font-medium text-foreground">
          {label}
        </Label>
        {description ? (
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  );
}

/** 行组：顶部分隔线 + 行与行之间的发丝线。 */
export function SettingRows({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("divide-y divide-border/50 border-t border-border/50", className)}>
      {children}
    </div>
  );
}