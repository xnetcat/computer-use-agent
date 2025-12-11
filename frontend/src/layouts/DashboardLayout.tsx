import { Outlet, useNavigate, Link } from "react-router-dom";
import { Settings as SettingsIcon } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useSessions } from "@/hooks/useSessions";
import { SessionList } from "@/components/SessionList";
import { SessionTimer } from "@/components/SessionTimer";
import { Timeline } from "@/components/Timeline";
// Note: SessionList and SessionTimer need refactoring to Shadcn too, but for now we wrap them.

export function DashboardLayout() {
  const auth = useAuth();
  const sessions = useSessions();
  const navigate = useNavigate();

  const handleSelectSession = async (sessionId: string) => {
    await sessions.selectSession(sessionId);
    navigate(`/chat/${sessionId}`);
  };

  const handleCreateSession = async () => {
    const session = await sessions.createSession();
    if (session) {
      navigate(`/chat/${session.id}`);
    }
  };

  return (
    <div className="flex h-screen bg-background text-foreground overflow-hidden">
      {/* Sidebar - for Session List primarily */}
      <aside className="w-80 border-r border-border bg-card/50 backdrop-blur-xl hidden md:flex flex-col">
        <Link
          to="/"
          className="p-4 border-b border-border flex items-center gap-2 hover:bg-accent/10 transition-colors"
        >
          <div className="h-8 w-8 rounded-lg bg-primary/20 flex items-center justify-center">
            <span className="text-lg">🤖</span>
          </div>
          <h1 className="font-semibold tracking-tight">Agent Dashboard</h1>
        </Link>

        <div className="flex-1 overflow-hidden">
          {/* Reusing existing SessionList for now, will receive styling updates via global CSS */}
          <SessionList
            sessions={sessions.sessions}
            currentSessionId={sessions.currentSession?.id || null}
            onSelectSession={handleSelectSession}
            onCreateSession={handleCreateSession}
            onDeleteSession={sessions.deleteSession}
            onRenameSession={sessions.renameSession}
            onUpdateSession={sessions.updateSession}
          />
        </div>

        <div className="p-4 border-t border-border space-y-2">
          <Link
            to="/settings"
            className="flex items-center gap-3 p-2 rounded-md hover:bg-accent/50 transition-colors text-muted-foreground hover:text-foreground"
          >
            <SettingsIcon className="h-4 w-4" />
            <span className="text-sm font-medium">Settings</span>
          </Link>
          <div className="flex items-center gap-3 p-2 rounded-md hover:bg-accent/50 transition-colors">
            <div className="h-8 w-8 rounded-full bg-gradient-to-br from-primary to-accent"></div>
            <div className="overflow-hidden">
              <p className="text-sm font-medium truncate">{auth.user?.email}</p>
              <button
                onClick={auth.logout}
                className="text-xs text-muted-foreground hover:text-primary text-left"
              >
                Log out
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col relative overflow-hidden">
        {/* Top Header (Mobile only or Global controls) */}
        <header className="h-14 border-b border-border bg-background/50 backdrop-blur-md flex items-center px-4 justify-between md:justify-end">
          <div className="md:hidden font-semibold">Agent Dashboard</div>

          <div className="flex items-center gap-4">
            {sessions.currentSession?.status === "ACTIVE" &&
              !sessions.currentSession.is_keep_alive && (
                <SessionTimer
                  createdAt={sessions.currentSession.created_at}
                  lastActiveAt={sessions.currentSession.last_active_at}
                  isKeepAlive={sessions.currentSession.is_keep_alive}
                  onExpire={() => {
                    // Do nothing on local expire, let backend handle true expiration
                    // or polling to update status
                  }}
                  onToggleKeepAlive={async (val) => {
                    if (sessions.currentSession?.id) {
                      await sessions.updateSession(sessions.currentSession.id, {
                        is_keep_alive: val,
                      });
                    }
                  }}
                />
              )}
          </div>
        </header>

        {/* Page Content */}
        <div className="flex-1 overflow-auto p-0 relative">
          <Outlet context={{ sessions }} />
        </div>

        {/* Timeline Overlay */}
        {sessions.currentSession?.id && (
          <Timeline sessionId={sessions.currentSession.id} />
        )}
      </main>
    </div>
  );
}
