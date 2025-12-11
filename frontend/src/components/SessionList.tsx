import { useState, useRef, useEffect } from "react";
import { Session } from "@/api/client";
import { SessionTimer } from "./SessionTimer";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Plus,
  Search,
  MessageSquare,
  Trash2,
  Edit2,
  Check,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface SessionListProps {
  sessions: Session[];
  currentSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onCreateSession: () => void;
  onDeleteSession: (sessionId: string) => void;
  onRenameSession?: (sessionId: string, newTitle: string) => Promise<unknown>;
  onUpdateSession?: (
    sessionId: string,
    data: { is_keep_alive: boolean }
  ) => void;
}

export function SessionList({
  sessions,
  currentSessionId,
  onSelectSession,
  onCreateSession,
  onDeleteSession,
  onRenameSession,
  onUpdateSession,
}: SessionListProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [editingSessionId, setEditingSessionId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingSessionId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingSessionId]);

  const filteredSessions = sessions.filter((session) =>
    (session.title || "Untitled Session")
      .toLowerCase()
      .includes(searchQuery.toLowerCase())
  );

  const getStatusColor = (status: string, isCurrentSession: boolean) => {
    switch (status) {
      case "ACTIVE":
        // If this is the currently viewed session, show as running (green)
        // Otherwise show as idle (yellow)
        return isCurrentSession
          ? "bg-green-500/10 text-green-500 border-green-500/20"
          : "bg-yellow-500/10 text-yellow-500 border-yellow-500/20";
      case "PENDING":
      case "STARTING":
        return "bg-yellow-500/10 text-yellow-500 border-yellow-500/20";
      case "ERROR":
        return "bg-red-500/10 text-red-500 border-red-500/20";
      case "CONCLUDED":
      case "COMPLETED":
        return "bg-slate-500/10 text-slate-500 border-slate-500/20";
      default:
        return "bg-slate-500/10 text-slate-500";
    }
  };

  const getStatusLabel = (status: string, isCurrentSession: boolean) => {
    switch (status) {
      case "ACTIVE":
        return isCurrentSession ? "Running" : "Idle";
      case "PENDING":
      case "STARTING":
        return "Starting";
      case "ERROR":
        return "Error";
      case "CONCLUDED":
      case "COMPLETED":
        return "Concluded";
      default:
        return status;
    }
  };

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return "Just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;
    return date.toLocaleDateString();
  };

  const handleStartRename = (e: React.MouseEvent, session: Session) => {
    e.stopPropagation();
    setEditingSessionId(session.id);
    setEditTitle(session.title || "");
  };

  const handleCancelRename = (e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingSessionId(null);
    setEditTitle("");
  };

  const handleConfirmRename = async (
    e: React.MouseEvent,
    sessionId: string
  ) => {
    e.stopPropagation();
    if (onRenameSession && editTitle.trim()) {
      await onRenameSession(sessionId, editTitle.trim());
    }
    setEditingSessionId(null);
    setEditTitle("");
  };

  const handleKeyDown = async (e: React.KeyboardEvent, sessionId: string) => {
    if (e.key === "Enter" && onRenameSession && editTitle.trim()) {
      e.stopPropagation();
      await onRenameSession(sessionId, editTitle.trim());
      setEditingSessionId(null);
      setEditTitle("");
    } else if (e.key === "Escape") {
      setEditingSessionId(null);
      setEditTitle("");
    }
  };

  return (
    <div className="flex flex-col h-full bg-transparent">
      <div className="p-3 border-b border-border/50">
        <Button
          onClick={onCreateSession}
          className="w-full gap-2"
          variant="default"
        >
          <Plus className="h-4 w-4" /> New Session
        </Button>
      </div>

      <div className="p-3">
        <div className="relative">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
          <Input
            type="text"
            placeholder="Search..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-8 h-9"
          />
        </div>
      </div>

      <div className="flex-1 overflow-auto p-2 space-y-1">
        {filteredSessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-center p-4 text-muted-foreground">
            {searchQuery ? (
              <>
                <Search className="h-8 w-8 mb-2 opacity-50" />
                <p className="text-sm">No sessions found</p>
              </>
            ) : (
              <>
                <MessageSquare className="h-8 w-8 mb-2 opacity-50" />
                <p className="text-sm">No sessions yet</p>
              </>
            )}
          </div>
        ) : (
          filteredSessions.map((session) => (
            <div
              key={session.id}
              className={cn(
                "group flex flex-col gap-2 p-3 rounded-md text-sm transition-all border cursor-pointer hover:bg-accent/50",
                session.id === currentSessionId
                  ? "bg-accent border-border shadow-sm"
                  : "bg-transparent border-transparent"
              )}
              onClick={() => onSelectSession(session.id)}
            >
              <div className="flex items-start justify-between gap-2">
                {editingSessionId === session.id ? (
                  <div
                    className="flex items-center gap-1 flex-1"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <Input
                      ref={editInputRef}
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => handleKeyDown(e, session.id)}
                      className="h-7 text-sm"
                      onClick={(e) => e.stopPropagation()}
                    />
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={(e) => handleConfirmRename(e, session.id)}
                    >
                      <Check className="h-3.5 w-3.5 text-green-500" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={handleCancelRename}
                    >
                      <X className="h-3.5 w-3.5 text-muted-foreground" />
                    </Button>
                  </div>
                ) : (
                  <>
                    <span className="font-medium truncate flex-1">
                      {session.title || "Untitled Session"}
                    </span>

                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {onRenameSession && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-6 w-6"
                          onClick={(e) => handleStartRename(e, session)}
                        >
                          <Edit2 className="h-3.5 w-3.5 text-muted-foreground hover:text-primary" />
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (confirm("Delete this session?")) {
                            onDeleteSession(session.id);
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-muted-foreground hover:text-destructive" />
                      </Button>
                    </div>
                  </>
                )}
              </div>

              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <div className="flex items-center gap-2">
                  <span
                    className={cn(
                      "px-1.5 py-0.5 rounded-full border text-[10px] font-medium uppercase tracking-wider",
                      getStatusColor(
                        session.status,
                        session.id === currentSessionId
                      )
                    )}
                  >
                    {getStatusLabel(
                      session.status,
                      session.id === currentSessionId
                    )}
                  </span>
                  <span>{formatDate(session.created_at)}</span>
                </div>
              </div>

              {session.status === "ACTIVE" && (
                <div onClick={(e) => e.stopPropagation()} className="mt-1">
                  <SessionTimer
                    createdAt={session.created_at}
                    lastActiveAt={session.last_active_at}
                    isKeepAlive={session.is_keep_alive}
                    onExpire={() => {}}
                    onToggleKeepAlive={
                      onUpdateSession
                        ? (val) =>
                            onUpdateSession(session.id, { is_keep_alive: val })
                        : undefined
                    }
                  />
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}



