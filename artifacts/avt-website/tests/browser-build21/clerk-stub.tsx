// Fixture-only stand-in for @clerk/react. Renders the account menu's custom items so tests can see them.
import type { ReactNode } from "react";
export const useAuth = () => ({ isLoaded: true, isSignedIn: true, userId: "fixture-user", getToken: async () => "fixture-token" });
function UserButtonImpl({ children }: { children?: ReactNode }) {
  return <div data-testid="user-menu" style={{ width: 36, height: 36, borderRadius: 18, background: "#24173A" }}><div data-testid="user-menu-items" hidden>{children}</div></div>;
}
const Items = ({ children }: { children?: ReactNode }) => <>{children}</>;
const MenuLink = ({ label }: { label: string }) => <span data-testid="user-menu-link">{label}</span>;
export const UserButton = Object.assign(UserButtonImpl, { MenuItems: Items, Link: MenuLink, Action: MenuLink });
