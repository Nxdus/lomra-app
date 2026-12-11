"use client";

import { SettingsIcon } from "lucide-react";
import { AgentSettings } from "@/components/agent-settings";
import { ApiKeysPanel } from "@/components/api-settings";
import { AppVersionFooter } from "@/components/app-version-footer";
import { LocalModelsPanel } from "@/components/local-models-panel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppUpdate } from "@/hooks/use-app-update";

const panelClassName = "-mx-3 min-h-0 overflow-y-auto overscroll-contain px-3 pb-5 sm:pb-6";

export function SettingsDialog({ triggerClassName }: { triggerClassName: string }) {
  const { info } = useAppUpdate();
  const updateAvailable = Boolean(info?.available);

  return <Dialog>
    <DialogTrigger render={<Button variant="ghost" className={triggerClassName} />} aria-label={updateAvailable ? "Settings (update available)" : undefined} title={updateAvailable ? "Update available" : undefined}>
      <SettingsIcon data-icon="inline-start" /> Settings
      {updateAvailable && <span aria-hidden="true" className="ml-auto size-2 rounded-full bg-primary" />}
    </DialogTrigger>
    <DialogContent className="flex flex-col gap-0 overflow-hidden rounded-3xl p-5 pb-0 sm:p-6 sm:pb-0 sm:has-[[data-local-models-panel]]:max-w-2xl">
      <DialogHeader className="mb-5 shrink-0 gap-2 pr-8">
        <DialogTitle>Settings</DialogTitle>
      </DialogHeader>
      <Tabs defaultValue="api" className="min-h-0 flex-1 gap-5">
        <TabsList className="w-full shrink-0">
          <TabsTrigger value="api">API keys</TabsTrigger>
          <TabsTrigger value="local">Local models</TabsTrigger>
          <TabsTrigger value="agents">Agents</TabsTrigger>
        </TabsList>
        <TabsContent value="api" className={panelClassName}><ApiKeysPanel /></TabsContent>
        <TabsContent value="local" data-local-models-panel className="min-h-0">
          <LocalModelsPanel />
        </TabsContent>
        <TabsContent value="agents" className={panelClassName}><AgentSettings /></TabsContent>
      </Tabs>
      <AppVersionFooter />
    </DialogContent>
  </Dialog>;
}
