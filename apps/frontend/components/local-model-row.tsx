import type { ReactNode } from "react";
import { EllipsisIcon } from "lucide-react";
import { Tip } from "@/components/tip";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

type Action = { label: string; icon: ReactNode; onClick: () => void; disabled?: boolean; destructive?: boolean; iconOnly?: boolean };

export function LocalModelRow({ name, description, size, status, control, action, secondary, settings }: {
  name: string;
  description: string;
  size: string;
  status?: string;
  control?: ReactNode;
  action?: Action;
  /** Additional action shown in the model's options menu. */
  secondary?: Action;
  settings?: ReactNode;
}) {
  const primary = action?.destructive ? undefined : action;
  const options = [secondary, action?.destructive ? action : undefined].filter((item): item is Action => !!item);
  const metadata = [description, size].filter(Boolean).join(" · ");
  const primaryButton = primary && <Button type="button" variant="outline" size={primary.iconOnly ? "icon-sm" : "sm"}
    aria-label={`${primary.label} ${name}`} disabled={primary.disabled} onClick={primary.onClick}>
    {primary.icon}
    {!primary.iconOnly && primary.label}
  </Button>;

  const summary = <span className="block min-w-0">
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="font-medium break-words [overflow-wrap:anywhere]">{name}</span>
      {status && <Badge variant="secondary" role="status" className="h-auto min-h-5 max-w-full whitespace-normal">{status}</Badge>}
    </span>
    {metadata && <span className="mt-1 block text-xs font-normal break-words tabular-nums text-muted-foreground">{metadata}</span>}
  </span>;

  const row = <div className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm", !settings && "py-3")}>
    <div className="min-w-0 flex-1 basis-32">
      {settings ? <AccordionTrigger aria-label={`Model settings for ${name}`}
        className="min-h-11 min-w-0 items-center gap-2 rounded-lg p-0 hover:no-underline">
        {summary}
      </AccordionTrigger> : summary}
    </div>
    <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
      {control}
      {primaryButton && (primary.iconOnly ? <Tip label={primary.label}>{primaryButton}</Tip> : primaryButton)}
      {options.length > 0 && <DropdownMenu>
        <DropdownMenuTrigger render={<Button type="button" variant="ghost" size="icon-sm" />} aria-label={`Options for ${name}`}>
          <EllipsisIcon aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto">
          <DropdownMenuGroup>
            {options.map((item) => <DropdownMenuItem key={item.label} variant={item.destructive ? "destructive" : "default"}
              disabled={item.disabled} onClick={item.onClick}>
              {item.icon}
              {item.label}
            </DropdownMenuItem>)}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>}
    </div>
  </div>;

  if (!settings) return row;
  return <Accordion className="overflow-visible rounded-none border-0">
    <AccordionItem value="settings" className="data-open:bg-transparent">
      {row}
      <AccordionContent
        panelClassName="h-(--accordion-panel-height) transition-[height] duration-200 ease-in-out data-starting-style:h-0 data-ending-style:h-0 data-open:animate-none data-closed:animate-none motion-reduce:transition-none"
        className="mb-2 flex h-auto flex-col gap-3 p-0"
      >{settings}</AccordionContent>
    </AccordionItem>
  </Accordion>;
}
