import { PageHeader } from "@/components/layout/page-header";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <PageHeader
        title="Settings"
        description="Configure how limpet.sh works for this organization."
        className="border-b px-4 py-6 sm:px-6"
      />
      <main className="flex min-w-0 flex-1 flex-col px-4 py-4 sm:px-6 sm:py-6">{children}</main>
    </div>
  );
}
