"use client";

import { BoxIcon, ImageIcon, MessageSquareTextIcon, ScanIcon, SquarePlayIcon } from "lucide-react";
import { Local3dSettings } from "@/components/local3d-settings";
import { LocalVideoSettings } from "@/components/local-video-settings";
import { OllamaSettings } from "@/components/ollama-settings";
import { PictureAiSettings } from "@/components/picture-ai-settings";
import { SdSettings } from "@/components/sd-settings";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export function LocalModelsPanel({ imageSearch, showVideo = true }: { imageSearch?: string; showVideo?: boolean }) {
  const categories = [
    { id: "language", label: "Language", name: "Language models", Icon: MessageSquareTextIcon, content: <OllamaSettings /> },
    { id: "image", label: "Image", name: "Image models", Icon: ImageIcon, content: <SdSettings search={imageSearch} /> },
    ...(showVideo ? [{ id: "video", label: "Video", name: "Video models", Icon: SquarePlayIcon, content: <LocalVideoSettings /> }] : []),
    { id: "3d", label: "3D", name: "3D models", Icon: BoxIcon, content: <Local3dSettings /> },
    { id: "tools", label: "Tools", name: "Picture tools", Icon: ScanIcon, content: <PictureAiSettings /> },
  ];

  return <Tabs key={imageSearch ? "image-search" : "catalog"} defaultValue={imageSearch ? "image" : "language"}
    className="h-[min(34rem,calc(var(--app-content-height)-15rem))] min-h-0 gap-4">
    <TabsList aria-label="Model categories" className="flex h-auto! w-full shrink-0 gap-1 rounded-2xl border border-border p-1">
      {categories.map(({ id, label, name, Icon }) => <TabsTrigger key={id} value={id} aria-label={name}
        className="h-auto min-h-14 min-w-0 flex-col gap-1 px-1 py-2 text-xs">
        <Icon aria-hidden="true" className="size-5" />
        {label}
      </TabsTrigger>)}
    </TabsList>
    {categories.map(({ id, content }) => <TabsContent key={id} value={id} keepMounted
      className="-mx-3 min-h-0 overflow-y-auto overscroll-contain px-3 pb-4">
      {content}
    </TabsContent>)}
  </Tabs>;
}
