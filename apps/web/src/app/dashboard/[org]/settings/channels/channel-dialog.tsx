"use client";

import { TriangleAlertIcon } from "@upkeep/ui/lib/chatcn-icons";
import { Spinner } from "@upkeep/ui/components/chatcn/spinner";
import { useState, useTransition } from "react";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useViewer } from "@/components/viewer-context";
import { channelType } from "@/lib/notifiers";
import type { ChannelRow } from "@/lib/queries-notifications";

import {
  createChannel,
  rotateChannelSecret,
  updateChannel,
} from "@/app/dashboard/[org]/notification-actions";
import { ChannelFields } from "./channel-forms";
import { SecretOnce } from "./secret-once";

// Create a channel of `type` (channel = undefined; the type is picked in
// the Add channel menu) or edit a channel. The form body is the channel
// type's generic, schema-driven form (channel-forms.tsx).
export function ChannelDialog({
  open,
  onOpenChange,
  channel,
  type: createType,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channel?: ChannelRow;
  type?: string;
}) {
  const { slug } = useViewer();
  const mode = channel ? "edit" : "create";
  const type = channel?.type ?? createType ?? "";
  const [name, setName] = useState(channel?.name ?? "");
  const [values, setValues] = useState<Record<string, string>>({ ...channel?.config });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, string> | null>(null);
  const [pending, startTransition] = useTransition();
  const [rotating, startRotate] = useTransition();
  const spec = channelType(type);

  function close(next: boolean) {
    onOpenChange(next);

    if (!next) {
      // Never keep a shown secret around for the next open.
      setShown(null);
      setErrors({});
      setError(null);

      if (!channel) {
        setName("");
        setValues({});
      }
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      let generated: Record<string, string> = {};

      if (channel) {
        const res = await updateChannel(slug, channel.id, { name, values });

        if (!res.ok) {
          setError(res.error);
          setErrors(res.fieldErrors ?? {});

          return;
        }
      } else {
        const res = await createChannel(slug, { name, type, values });

        if (!res.ok) {
          setError(res.error);
          setErrors(res.fieldErrors ?? {});

          return;
        }

        generated = res.generated;
      }

      setErrors({});

      if (Object.keys(generated).length > 0) setShown(generated);
      else close(false);
    });
  }

  function rotate(key: string) {
    if (!channel) return;

    startRotate(async () => {
      const res = await rotateChannelSecret(slug, channel.id, key);

      if (res.ok) setShown({ [key]: res.secret });
      else setError(res.error);
    });
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {shown ? "Channel secret" : mode === "create" ? "Add channel" : `Edit ${channel?.name}`}
          </DialogTitle>
          <DialogDescription>{spec?.description}</DialogDescription>
        </DialogHeader>

        {shown ? (
          <>
            <SecretOnce type={type} secrets={shown} />
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4">
            {error && (
              <Alert variant="destructive">
                <TriangleAlertIcon className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="channel-name">
                Name<span className="text-chatcn-red">*</span>
              </Label>
              <Input
                id="channel-name"
                value={name}
                maxLength={100}
                placeholder="e.g. Ops webhook"
                aria-invalid={!!errors.name}
                onChange={(e) => setName(e.target.value)}
              />
              {errors.name && <p className="text-chatcn-red text-xs">{errors.name}</p>}
            </div>
            {spec ? (
              <ChannelFields
                spec={spec}
                values={values}
                onChange={(k, v) => setValues((prev) => ({ ...prev, [k]: v }))}
                errors={errors}
                mode={mode}
                secretKeys={channel?.secretKeys ?? []}
                onRotate={rotate}
                rotating={rotating}
              />
            ) : (
              <p className="text-chatcn-fg-muted text-sm">
                This channel type ({type}) is not supported by this version.
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={pending || !spec}>
                {pending && <Spinner />}
                {mode === "create" ? "Add channel" : "Save"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
