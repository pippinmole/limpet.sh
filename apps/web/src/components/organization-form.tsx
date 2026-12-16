"use client";

import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { OrganizationInput, SaveResult } from "@/lib/organizations/manage";
import { orgPath } from "@/lib/organizations/path";
import { randomSlug, slugError, suggestSlug } from "@/lib/organizations/slug";

export function OrganizationForm({
  initial,
  save,
  readOnly = false,
}: {
  initial?: OrganizationInput;
  save: (input: OrganizationInput) => Promise<SaveResult>;
  readOnly?: boolean;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [address, setAddress] = useState(initial?.slug);
  // Kept between keystrokes, so a name that gives no address doesn't get a new
  // random one each time it changes.
  const [fallback] = useState(randomSlug);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const slug = address ?? (name.trim() ? suggestSlug(name, fallback) : "");
  const invalid = slugError(slug);
  const moving = initial && slug !== initial.slug;

  function submit(e: React.FormEvent) {
    e.preventDefault();

    if (readOnly || pending) return;

    setSaved(false);

    if (invalid) {
      setError(invalid);

      return;
    }

    setError("");
    startTransition(async () => {
      const result = await save({ name, slug });

      if (!result.ok) {
        setError(result.error);

        return;
      }

      if (!initial || moving) {
        window.location.replace(orgPath(result.slug, initial ? "/settings/general" : ""));

        return;
      }

      setName(name.trim());
      setSaved(true);
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col items-start gap-4"
      onChange={() => {
        setError("");
        setSaved(false);
      }}
    >
      <div className="flex w-full flex-col gap-1.5">
        <Label htmlFor="organization-name">Organization name</Label>
        <Input
          id="organization-name"
          required
          value={name}
          placeholder="Acme"
          autoComplete="organization"
          readOnly={readOnly}
          disabled={pending}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="flex w-full flex-col gap-1.5">
        <Label htmlFor="organization-address">Address</Label>
        <div className="relative">
          <span
            aria-hidden
            className="text-chatcn-fg-muted absolute top-1/2 left-3 -translate-y-1/2 font-mono text-sm"
          >
            /
          </span>
          <Input
            id="organization-address"
            className="pl-6 font-mono"
            value={slug}
            placeholder="acme"
            spellCheck={false}
            autoCapitalize="none"
            autoComplete="off"
            required
            readOnly={readOnly}
            disabled={pending}
            aria-describedby={readOnly ? undefined : "address-help"}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>
        {!readOnly && (
          <p id="address-help" className="text-chatcn-fg-muted text-sm">
            Use 3–40 lowercase letters, digits or single hyphens.
          </p>
        )}
        {moving && (
          <p className="text-chatcn-fg text-sm" role="status">
            Old links, including ones in past alerts, will stop working.
          </p>
        )}
      </div>
      {error && (
        <p role="alert" className="text-chatcn-red text-sm">
          {error}
        </p>
      )}
      {!readOnly && (
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            disabled={
              pending || !name.trim() || (initial && !moving && name.trim() === initial.name)
            }
          >
            {pending && <Spinner />}
            {initial ? "Save changes" : "Create organization"}
          </Button>
          {saved && (
            <span className="text-chatcn-fg-muted text-sm" role="status">
              Changes saved.
            </span>
          )}
        </div>
      )}
    </form>
  );
}
