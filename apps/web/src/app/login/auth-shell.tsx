import Link from "next/link";
import type { ReactNode } from "react";

import { ChartBackdrop } from "@/components/backdrop/chart-backdrop";
import { LimpetMark } from "@/components/brand";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

// Brand mark and card shared by the sign-in, sign-up and other pages without a
// sidebar, in front of a faded wall of example charts.
export function BrandMark() {
  return (
    <Link href="/" className="flex items-center gap-2 text-lg font-semibold tracking-tight">
      <LimpetMark className="size-6" />
      limpet.sh
    </Link>
  );
}

export function AuthShell({
  title,
  description,
  footer,
  children,
  className,
}: {
  title: string;
  description: string;
  footer: ReactNode;
  children: ReactNode;
  className?: string; // the card's, e.g. a wider max-w-* for a longer page
}) {
  return (
    <main className="bg-chatcn-bg isolate flex min-h-screen flex-col items-center justify-center gap-6 px-4 py-12">
      <ChartBackdrop />
      <BrandMark />
      <Card className={cn("w-full max-w-sm", className)}>
        <CardHeader>
          <CardTitle className="text-xl">
            <h1>{title}</h1>
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>{children}</CardContent>
        <CardFooter className="text-chatcn-fg-muted justify-center text-sm">{footer}</CardFooter>
      </Card>
    </main>
  );
}
