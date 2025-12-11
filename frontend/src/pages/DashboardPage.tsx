import { useOutletContext, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Plus, MonitorPlay } from "lucide-react";
import { useSessions } from "@/hooks/useSessions";

type SessionsContext = { sessions: ReturnType<typeof useSessions> };

export function DashboardPage() {
  const { sessions } = useOutletContext<SessionsContext>();
  const navigate = useNavigate();

  const handleCreateSession = async () => {
    const session = await sessions.createSession();
    if (session) {
      navigate(`/chat/${session.id}`);
    }
  };

  return (
    <div className="flex h-full flex-col items-center justify-center p-8 text-center animate-in fade-in duration-500">
      <div className="mb-8 rounded-full bg-primary/10 p-8 ring-1 ring-primary/20">
        <MonitorPlay className="h-16 w-16 text-primary" />
      </div>

      <h2 className="text-3xl font-bold tracking-tight">
        Welcome to Computer Use
      </h2>
      <p className="mt-4 max-w-lg text-muted-foreground text-lg">
        Select a session from the sidebar to continue your work, or create a new
        session to start a fresh computer use agent.
      </p>

      <div className="mt-8 flex gap-4">
        <Button
          size="lg"
          className="gap-2 text-md h-12 px-8"
          onClick={handleCreateSession}
        >
          <Plus className="h-5 w-5" />
          Create New Session
        </Button>
      </div>

      <div className="mt-12 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 max-w-4xl w-full">
        {/* Could show recent sessions cards here eventually */}
      </div>
    </div>
  );
}
