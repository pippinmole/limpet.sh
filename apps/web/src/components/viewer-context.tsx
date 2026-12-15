"use client";

import { createContext, useContext } from "react";

import { canAdminister, type Role } from "@/lib/roles";

// The organization in the address and the signed-in user's role in it, for
// client components, provided by the app/dashboard/[org] layout. The role is UX only:
// it decides which write controls to show. The server re-checks the role on
// every write (lib/viewer.ts requireAdmin).
type ClientViewer = { slug: string; role: Role; isAdmin: boolean; isOwner: boolean };

const ViewerContext = createContext<ClientViewer | null>(null);

export function ViewerProvider({
  slug,
  role,
  children,
}: {
  slug: string;
  role: Role;
  children: React.ReactNode;
}) {
  return (
    <ViewerContext.Provider
      value={{ slug, role, isAdmin: canAdminister(role), isOwner: role === "owner" }}
    >
      {children}
    </ViewerContext.Provider>
  );
}

// Throws outside the organization's pages: a default would build links to
// nowhere.
export function useViewer(): ClientViewer {
  const viewer = useContext(ViewerContext);

  if (!viewer) throw new Error("useViewer needs a ViewerProvider (the app/dashboard/[org] layout)");

  return viewer;
}

// Wraps a write control (an "Add ..." button, a row's action menu) so it
// renders only for owners and admins; members see nothing in its place.
export function adminOnly<P extends object>(Component: React.ComponentType<P>) {
  function AdminOnlyControl(props: P) {
    return useViewer().isAdmin ? <Component {...props} /> : null;
  }

  AdminOnlyControl.displayName = `adminOnly(${Component.displayName ?? Component.name})`;

  return AdminOnlyControl;
}

// Renders children only for owners and admins. For write controls (add, edit, delete
// buttons and menus) that members shouldn't see.
export function AdminOnly({
  children,
  fallback = null,
}: {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  return useViewer().isAdmin ? children : fallback;
}
