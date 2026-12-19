"use client";

import { CheckIcon, ChevronDownIcon, TriangleAlertIcon } from "@limpet/ui/lib/chatcn-icons";
import { Spinner } from "@limpet/ui/components/chatcn/spinner";
import { Popover } from "radix-ui";
import { useState, useTransition } from "react";

import { NotificationSettingsLink } from "@/components/notifications/links";
import { ChannelCheckList, FieldError, toggle } from "@/components/notifications/shared";
import { Alert, AlertDescription } from "@/components/ui/alert";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useViewer } from "@/components/viewer-context";
import type { ChannelRow } from "@/lib/queries-notifications";
import type { ScheduleRow } from "@/lib/queries-reports";
import {
  browserTimeZone,
  MAX_DAY_OF_MONTH,
  type ScheduleInput,
  timeZoneOptions,
  WEEKDAYS,
} from "@/lib/report-schedules";

import {
  createReportSchedule,
  updateReportSchedule,
} from "@/app/dashboard/[org]/notification-actions";

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const MINUTES = Array.from({ length: 60 }, (_, m) => m);
const DAYS = Array.from({ length: MAX_DAY_OF_MONTH }, (_, i) => i + 1);

// Create (schedule = undefined) or edit a report schedule. Rendered only
// while open, so the browser's timezone default is read on the client.
export function ScheduleDialog({
  open,
  onOpenChange,
  schedule,
  channels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  schedule?: ScheduleRow;
  channels: ChannelRow[];
}) {
  const { slug } = useViewer();
  const [v, setV] = useState<ScheduleInput>(() => ({
    name: schedule?.name ?? "",
    enabled: schedule?.enabled ?? true,
    cadence: schedule?.cadence ?? "weekly",
    weekday: schedule?.weekday ?? 1,
    dayOfMonth: schedule?.dayOfMonth ?? 1,
    hour: schedule?.hour ?? 9,
    minute: schedule?.minute ?? 0,
    timezone: schedule?.timezone ?? browserTimeZone(),
    channelIds:
      schedule?.channels.map((c) => c.id) ?? (channels.length === 1 ? [channels[0].id] : []),
  }));
  const [zoneOpen, setZoneOpen] = useState(false);
  const [zones] = useState(() => timeZoneOptions(v.timezone));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const set = <K extends keyof ScheduleInput>(k: K, val: ScheduleInput[K]) =>
    setV((prev) => ({ ...prev, [k]: val }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = schedule
        ? await updateReportSchedule(slug, schedule.id, v)
        : await createReportSchedule(slug, v);

      if (!res.ok) {
        setError(res.error);
        setErrors(res.fieldErrors ?? {});

        return;
      }

      onOpenChange(false);
    });
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{schedule ? `Edit ${schedule.name}` : "New report schedule"}</DialogTitle>
          <DialogDescription>
            A report of your whole estate (what to patch, what changed, what isn&apos;t reporting),
            sent to the channels you pick.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {error && (
            <Alert variant="destructive">
              <TriangleAlertIcon className="h-4 w-4" />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="schedule-name">Name</Label>
            <Input
              id="schedule-name"
              value={v.name}
              maxLength={100}
              placeholder="e.g. Monday patch list"
              aria-invalid={!!errors.name}
              onChange={(e) => set("name", e.target.value)}
            />
            <FieldError msg={errors.name} />
          </div>

          <div
            className={
              v.cadence === "daily" ? "grid gap-3 sm:grid-cols-2" : "grid gap-3 sm:grid-cols-3"
            }
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-cadence">Every</Label>
              <Select
                value={v.cadence}
                onValueChange={(s) => set("cadence", s as ScheduleInput["cadence"])}
              >
                <SelectTrigger id="schedule-cadence" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="daily">Day</SelectItem>
                  <SelectItem value="weekly">Week</SelectItem>
                  <SelectItem value="monthly">Month</SelectItem>
                </SelectContent>
              </Select>
              <FieldError msg={errors.cadence} />
            </div>
            {v.cadence === "weekly" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-weekday">On</Label>
                <Select value={String(v.weekday)} onValueChange={(s) => set("weekday", Number(s))}>
                  <SelectTrigger id="schedule-weekday" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {WEEKDAYS.map((d, i) => (
                      <SelectItem key={d} value={String(i)}>
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError msg={errors.weekday} />
              </div>
            )}
            {v.cadence === "monthly" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-day">On day</Label>
                <Select
                  value={String(v.dayOfMonth)}
                  onValueChange={(s) => set("dayOfMonth", Number(s))}
                >
                  <SelectTrigger id="schedule-day" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {DAYS.map((d) => (
                      <SelectItem key={d} value={String(d)}>
                        {d}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldError msg={errors.dayOfMonth} />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-hour">At</Label>
              <div className="flex items-center gap-1">
                {(["hour", "minute"] as const).map((unit) => (
                  <Select
                    key={unit}
                    value={String(v[unit])}
                    onValueChange={(s) => set(unit, Number(s))}
                  >
                    {unit === "minute" && <span aria-hidden="true">:</span>}
                    <SelectTrigger
                      id={`schedule-${unit}`}
                      aria-label={unit === "hour" ? "Hour" : "Minute"}
                      className="flex-1 gap-1 px-2 tabular-nums"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(unit === "hour" ? HOURS : MINUTES).map((value) => (
                        <SelectItem key={value} value={String(value)}>
                          {String(value).padStart(2, "0")}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ))}
              </div>
              <FieldError msg={errors.hour ?? errors.minute} />
            </div>
            {v.cadence === "monthly" && (
              <p className="text-chatcn-fg-muted text-xs sm:col-span-3">
                Days 1 to {MAX_DAY_OF_MONTH} only, so every month has the day.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="schedule-timezone">Timezone</Label>
            <Popover.Root modal open={zoneOpen} onOpenChange={setZoneOpen}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  id="schedule-timezone"
                  aria-invalid={!!errors.timezone}
                  className="border-chatcn-border bg-chatcn-card rounded-chatcn-md chatcn-text-14 focus-visible:shadow-chatcn-input-focus flex h-8 items-center justify-between border px-2.5 outline-none"
                >
                  {v.timezone}
                  <ChevronDownIcon className="text-chatcn-fg-muted size-4" />
                </button>
              </Popover.Trigger>
              <Popover.Portal>
                <Popover.Content
                  aria-label="Choose timezone"
                  sideOffset={4}
                  collisionPadding={12}
                  className="border-chatcn-border rounded-chatcn-xl z-[100] w-[var(--radix-popover-trigger-width)] overflow-hidden border shadow-lg"
                >
                  <Command label="Timezone">
                    <CommandInput placeholder="Search timezones…" />
                    <CommandList className="max-h-[min(16rem,calc(var(--radix-popover-content-available-height)-3rem))] p-1">
                      <CommandEmpty>No matching timezone</CommandEmpty>
                      {zones.map((zone) => (
                        <CommandItem
                          key={zone}
                          value={zone}
                          keywords={[zone.replaceAll("_", " ")]}
                          onSelect={() => {
                            set("timezone", zone);
                            setZoneOpen(false);
                          }}
                        >
                          {zone}
                          {zone === v.timezone && <CheckIcon className="ml-auto size-4" />}
                        </CommandItem>
                      ))}
                    </CommandList>
                  </Command>
                </Popover.Content>
              </Popover.Portal>
            </Popover.Root>
            <FieldError msg={errors.timezone} />
            <p className="text-chatcn-fg-muted text-xs">
              Reports follow local time in this timezone, including daylight saving changes.
            </p>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label>Send to</Label>
            {channels.length === 0 ? (
              <p className="text-chatcn-fg-muted text-sm">
                No channels yet: add one in <NotificationSettingsLink /> first.
              </p>
            ) : (
              <ChannelCheckList
                channels={channels}
                selected={v.channelIds}
                onToggle={(c) => set("channelIds", toggle(v.channelIds, c))}
              />
            )}
            <FieldError msg={errors.channelIds} />
          </div>

          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-chatcn-primary size-4"
              checked={v.enabled}
              onChange={(e) => set("enabled", e.target.checked)}
            />
            Enabled (send on schedule)
          </label>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending}>
              {pending && <Spinner />}
              {schedule ? "Save" : "Create schedule"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
