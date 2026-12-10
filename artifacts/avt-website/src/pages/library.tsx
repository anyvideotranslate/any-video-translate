import { Link } from "wouter";
import AuthGate, { AppShell } from "@/components/translate/AuthGate";
import RecentList from "@/components/translate/RecentList";

export default function Library() {
  return (
    <AuthGate>
      <AppShell>
        <div className="avt-row" style={{ justifyContent: "space-between" }}>
          <h1 className="avt-h1">Library</h1>
          <Link href="/translate" className="avt-btn avt-btn-primary">Translate a video</Link>
        </div>
        <RecentList filters />
      </AppShell>
    </AuthGate>
  );
}
