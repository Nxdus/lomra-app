import type { RefObject } from "react";
import { SearchIcon, XIcon } from "lucide-react";
import { Tip } from "@/components/tip";
import { ComboboxInput } from "@/components/ui/combobox";
import { InputGroupAddon, InputGroupButton } from "@/components/ui/input-group";

export function LocalModelSearchInput({ input, query, onClear, label = "Hugging Face model search",
  placeholder = "Search models or paste a link", maxLength = 1800, disabled = false }: {
  input: RefObject<HTMLInputElement | null>;
  query: string;
  onClear: () => void;
  label?: string;
  placeholder?: string;
  maxLength?: number;
  disabled?: boolean;
}) {
  return <ComboboxInput ref={input} showTrigger={false} aria-label={label} placeholder={placeholder}
    autoComplete="off" spellCheck={false} maxLength={maxLength} disabled={disabled}>
    <InputGroupAddon><SearchIcon aria-hidden="true" /></InputGroupAddon>
    {query && <InputGroupAddon align="inline-end"><Tip label="Clear search">
      <InputGroupButton size="icon-sm" aria-label="Clear search" disabled={disabled} onClick={() => {
        onClear();
        input.current?.focus();
      }}><XIcon aria-hidden="true" /></InputGroupButton>
    </Tip></InputGroupAddon>}
  </ComboboxInput>;
}
