import { Badge } from "@/components/ui/badge";

export function LocalModelHeading({ id, title, description, status }: {
  id: string;
  title: string;
  description: string;
  status?: string;
}) {
  return <div>
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <h2 id={id} className="font-heading text-lg leading-tight font-semibold">{title}</h2>
      {status && <Badge variant="secondary" role="status">{status}</Badge>}
    </div>
    <p className="mt-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">{description}</p>
  </div>;
}
