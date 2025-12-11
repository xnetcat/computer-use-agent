import { useEffect, useState, useRef } from "react";
import { useParams, useOutletContext, useNavigate } from "react-router-dom";
import { VNCViewer } from "@/components/VNCViewer";
import { ChatPanel } from "@/components/ChatPanel";
import { Button } from "@/components/ui/button";
import { api } from "@/api/client";
import { Home, Plus, AlertCircle } from "lucide-react";
import { useSessions } from "@/hooks/useSessions";

type SessionsContext = { sessions: ReturnType<typeof useSessions> };

// Typing animation hook
function useTypingAnimation(text: string, speed: number = 30) {
  const [displayedText, setDisplayedText] = useState("");
  const [isTyping, setIsTyping] = useState(false);
  const previousTextRef = useRef("");

  useEffect(() => {
    if (text === previousTextRef.current) return;

    // If text changed, start typing animation
    setIsTyping(true);
    setDisplayedText("");
    previousTextRef.current = text;

    let index = 0;
    const interval = setInterval(() => {
      if (index < text.length) {
        setDisplayedText(text.slice(0, index + 1));
        index++;
      } else {
        setIsTyping(false);
        clearInterval(interval);
      }
    }, speed);

    return () => clearInterval(interval);
  }, [text, speed]);

  return { displayedText, isTyping };
}

export function ChatPage() {
  const { sessionId } = useParams();
  const { sessions } = useOutletContext<SessionsContext>();
  const navigate = useNavigate();
  const [agentReady, setAgentReady] = useState(false);

  // Get session title - prefer from sessions list (updated via SSE) over currentSession
  const sessionFromList = sessions.sessions.find((s) => s.id === sessionId);
  const sessionTitle =
    sessionFromList?.title ||
    sessions.currentSession?.title ||
    "Untitled Session";
  const { displayedText, isTyping } = useTypingAnimation(sessionTitle, 25);

  // Select session when mounting or ID changes
  useEffect(() => {
    if (sessionId && sessions.currentSession?.id !== sessionId) {
      sessions.selectSession(sessionId);
    }
  }, [sessionId, sessions.selectSession, sessions.currentSession?.id]);

  // Track agent readiness
  useEffect(() => {
    const currentSessionId = sessions.currentSession?.id;
    if (!currentSessionId) {
      setAgentReady(false);
      return;
    }

    const isConcluded = sessions.currentSession?.status === "CONCLUDED";
    const isError = sessions.currentSession?.status === "ERROR";

    if (isConcluded || isError) {
      setAgentReady(true); // Allow viewing concluded or errored sessions
      return;
    }

    let mounted = true;
    const pollHealth = async () => {
      try {
        const data = await api.checkAgentHealth(currentSessionId);
        if (data.healthy && mounted) {
          setAgentReady(true);
          return;
        }
      } catch (e) {
        // Ignore and retry
      }

      if (mounted) {
        setTimeout(pollHealth, 1000);
      }
    };

    setAgentReady(false);
    pollHealth();

    return () => {
      mounted = false;
    };
  }, [sessions.currentSession?.id, sessions.currentSession?.status]);

  if (sessions.loading && !sessions.currentSession) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
      </div>
    );
  }

  if (!sessions.currentSession) {
    const handleCreateSession = async () => {
      const session = await sessions.createSession();
      if (session) {
        navigate(`/chat/${session.id}`);
      }
    };

    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex flex-col items-center gap-6 p-8 max-w-md text-center">
          <div className="h-16 w-16 rounded-full bg-muted/50 flex items-center justify-center">
            <AlertCircle className="h-8 w-8 text-muted-foreground" />
          </div>
          <div>
            <h2 className="text-lg font-semibold mb-2">Session not found</h2>
            <p className="text-sm text-muted-foreground">
              This session may have been deleted or expired.
            </p>
          </div>
          <div className="flex gap-3">
            <Button
              variant="outline"
              onClick={() => navigate("/")}
              className="gap-2"
            >
              <Home className="h-4 w-4" />
              Go Home
            </Button>
            <Button onClick={handleCreateSession} className="gap-2">
              <Plus className="h-4 w-4" />
              New Session
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const isConcluded = sessions.currentSession.status === "CONCLUDED";

  return (
    <div className="flex h-full flex-col lg:flex-row overflow-hidden relative">
      {/* VNC Viewer Area - takes remaining space */}
      <div className="flex-1 bg-black/90 relative overflow-hidden flex flex-col">
        {/* Session Title Header */}
        <div className="absolute top-3 left-3 z-20">
          <div className="bg-background/80 backdrop-blur-md px-3 py-1.5 rounded-md border border-border/50 shadow-lg">
            <span className="text-sm font-medium">
              {displayedText}
              {isTyping && (
                <span className="inline-block w-0.5 h-4 bg-primary ml-0.5 animate-pulse" />
              )}
            </span>
          </div>
        </div>

        <div className="flex-1 relative">
          <VNCViewer
            vncPort={sessions.currentSession.vnc_port}
            novncPort={sessions.currentSession.novnc_port}
            novncUrl={sessions.currentSession.novnc_url}
            sessionId={sessions.currentSession.id}
            sessionStatus={sessions.currentSession.status}
          />
        </div>
      </div>

      {/* Chat Panel Sidebar - Fixed width on desktop */}
      <div className="w-full lg:w-[420px] border-l border-border bg-background flex flex-col h-[40vh] lg:h-full z-10 shadow-xl">
        <ChatPanel
          messages={sessions.messages}
          streamEvents={sessions.streamEvents}
          streamingMessage={sessions.streamingMessage}
          onSendMessage={sessions.sendMessage}
          sessionActive={sessions.currentSession.status === "ACTIVE"}
          sessionId={sessions.currentSession.id}
          agentReady={agentReady}
          sessionConcluded={isConcluded}
          connectionStatus={sessions.connectionStatus}
          sessionTitle={displayedText}
          isTypingTitle={isTyping}
          sessionStatus={sessions.currentSession.status}
        />
      </div>
    </div>
  );
}
