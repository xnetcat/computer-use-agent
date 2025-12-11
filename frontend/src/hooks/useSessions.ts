import { useState, useEffect, useCallback, useRef } from "react";
import { api, ApiError, Session, Message } from "../api/client";

export interface StreamEvent {
  type: string;
  data: unknown;
}

export type ConnectionStatus =
  | "disconnected"
  | "connecting"
  | "connected"
  | "error";

export function useSessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [currentSession, setCurrentSession] = useState<Session | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Current streaming message being built (not yet saved to DB)
  const [streamingMessage, setStreamingMessage] = useState<Message | null>(
    null
  );
  // Keep streamEvents for system messages and legacy compatibility
  const [streamEvents, setStreamEvents] = useState<StreamEvent[]>([]);
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>("disconnected");
  const socketRef = useRef<WebSocket | null>(null);
  const pollIntervalRef = useRef<number | null>(null);
  const touchIntervalRef = useRef<number | null>(null);

  const fetchSessions = useCallback(async () => {
    try {
      const data = await api.getSessions();
      setSessions(data.sessions);
      return data.sessions;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to fetch sessions");
      return [];
    }
  }, []);

  // Fetch sessions on mount and poll every 10 seconds
  useEffect(() => {
    fetchSessions();

    pollIntervalRef.current = window.setInterval(() => {
      fetchSessions();
    }, 10000);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, [fetchSessions]);

  const disconnect = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.close();
      socketRef.current = null;
    }
    setConnectionStatus("disconnected");
  }, []);

  // Generate next session number
  const getNextSessionNumber = useCallback(() => {
    const sessionNumbers = sessions
      .map((s) => {
        const match = s.title?.match(/^Session #(\d+)$/);
        return match ? parseInt(match[1], 10) : 0;
      })
      .filter((n) => n > 0);

    return sessionNumbers.length > 0 ? Math.max(...sessionNumbers) + 1 : 1;
  }, [sessions]);

  const createSession = async (title?: string, fromSessionId?: string) => {
    setLoading(true);
    setError(null);
    disconnect();
    // Clear session immediately to show loading state
    setCurrentSession(null);
    setMessages([]);
    setStreamEvents([]);

    try {
      // Auto-generate title if not provided
      const sessionTitle = title || `Session #${getNextSessionNumber()}`;
      const session = await api.createSession(sessionTitle, fromSessionId);
      setSessions((prev) => [session, ...prev]);
      setCurrentSession(session);
      return session;
    } catch (err) {
      // Check for MAX_AGENTS_EXCEEDED error
      if (err instanceof ApiError && err.code === "MAX_AGENTS_EXCEEDED") {
        setError(
          "All agent slots are currently in use. Please try again later or wait for an existing session to complete."
        );
      } else {
        setError(
          err instanceof Error ? err.message : "Failed to create session"
        );
      }
      throw err;
    } finally {
      setLoading(false);
    }
  };

  // Track if selectSession is currently in progress to prevent duplicate calls
  const selectingSessionRef = useRef<string | null>(null);

  const selectSession = useCallback(
    async (sessionId: string | null) => {
      // Prevent duplicate selection of the same session
      if (selectingSessionRef.current === sessionId) {
        return;
      }

      // If already selected and connected, don't re-select
      if (
        sessionId &&
        currentSession?.id === sessionId &&
        connectionStatus === "connected"
      ) {
        return;
      }

      selectingSessionRef.current = sessionId;
      disconnect();

      if (!sessionId) {
        setCurrentSession(null);
        setMessages([]);
        setStreamEvents([]);
        selectingSessionRef.current = null;
        return;
      }

      setLoading(true);
      // Clear current session immediately to prevent stale data
      setCurrentSession(null);
      setMessages([]);
      setStreamEvents([]);

      try {
        const session = await api.getSession(sessionId);
        setCurrentSession(session);
      } catch (e) {
        // Session might have been deleted
        setError(e instanceof Error ? e.message : "Failed to load session");
        setCurrentSession(null);
        // Remove from local session list if it's a 404
        setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      } finally {
        setLoading(false);
        selectingSessionRef.current = null;
      }
    },
    [disconnect, currentSession?.id, connectionStatus]
  );

  const deleteSession = async (sessionId: string) => {
    try {
      await api.deleteSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));

      if (currentSession?.id === sessionId) {
        disconnect();
        setCurrentSession(null);
        setMessages([]);
        setStreamEvents([]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to delete session");
    }
  };

  const renameSession = async (sessionId: string, newTitle: string) => {
    try {
      const updated = await api.renameSession(sessionId, newTitle);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? updated : s))
      );
      if (currentSession?.id === sessionId) {
        setCurrentSession(updated);
      }
      return updated;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to rename session");
      throw e;
    }
  };

  const restartSession = async (sessionId: string) => {
    setLoading(true);
    setError(null);
    disconnect();
    setMessages([]);
    setStreamEvents([]);

    try {
      const restarted = await api.restartSession(sessionId);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? restarted : s))
      );
      setCurrentSession(restarted);
      return restarted;
    } catch (e) {
      // Check for MAX_AGENTS_EXCEEDED error
      if (e instanceof ApiError && e.code === "MAX_AGENTS_EXCEEDED") {
        setError(
          "All agent slots are currently in use. Please try again later or wait for an existing session to complete."
        );
      } else {
        setError(e instanceof Error ? e.message : "Failed to restart session");
      }
      throw e;
    } finally {
      setLoading(false);
    }
  };

  const touchSession = useCallback(async () => {
    if (!currentSession?.id || currentSession.status !== "ACTIVE") return;

    // Optimistic update
    const now = new Date().toISOString();

    setCurrentSession((prev) =>
      prev ? { ...prev, last_active_at: now } : null
    );

    setSessions((prev) =>
      prev.map((s) =>
        s.id === currentSession.id ? { ...s, last_active_at: now } : s
      )
    );

    try {
      await api.touchSession(currentSession.id);
    } catch (e) {
      // Silently fail - not critical, next poll will correct if needed
      console.debug("Touch failed:", e);
    }
  }, [currentSession?.id, currentSession?.status]);

  const connect = useCallback(
    (sessionId: string) => {
      disconnect();
      setConnectionStatus("connecting");

      // Use EventSource for SSE streaming
      const url = api.getSSEUrl(sessionId);
      const eventSource = new EventSource(url);

      // Store EventSource in socketRef (reusing the ref)
      socketRef.current = eventSource as unknown as WebSocket;

      eventSource.onopen = () => {
        console.log("SSE connected");
        setConnectionStatus("connected");
        setError(null);
      };

      eventSource.onmessage = (event) => {
        try {
          const payload = JSON.parse(event.data);
          const { type, data } = payload;

          if (type === "history") {
            setMessages(data);
            // Clear streaming state when history is received
            setStreamingMessage(null);
            setStreamEvents([]);
          } else if (type === "message") {
            // A complete message from DB - add to messages and clear streaming
            setMessages((prev) => {
              const exists = prev.some((m) => m.id === data.id);
              if (exists) return prev;
              return [...prev, data];
            });
            // Clear streaming message when the saved message arrives
            // Use a small delay to prevent UI flash while the message list updates
            setTimeout(() => {
              setStreamingMessage(null);
            }, 100);
          } else if (type === "text") {
            // Text token from streaming - append to current streaming message
            const textContent =
              typeof data === "string"
                ? data
                : (data as { text?: string }).text || "";
            setStreamingMessage((prev) => {
              if (!prev) {
                // Create new streaming message
                return {
                  id: `streaming-${Date.now()}`,
                  session_id: sessionId,
                  role: "ASSISTANT",
                  content: textContent,
                  parts: [{ type: "text", text: textContent }],
                  metadata: {},
                  created_at: new Date().toISOString(),
                  isStreaming: true,
                };
              }

              // Update existing streaming message
              const parts = [...(prev.parts || [])];
              const lastPart = parts[parts.length - 1];

              if (lastPart && lastPart.type === "text") {
                // Append to last text part
                parts[parts.length - 1] = {
                  ...lastPart,
                  text: lastPart.text + textContent,
                };
              } else {
                // Append new text part
                parts.push({ type: "text", text: textContent });
              }

              return {
                ...prev,
                // Update content string for completeness (though parts are used for rendering)
                content: ((prev.content as string) || "") + textContent,
                parts: parts,
              };
            });
          } else if (type === "tool_use" || type === "tool_result") {
            // Tool events - add as parts to streaming message
            setStreamingMessage((prev) => {
              const newPart =
                type === "tool_use"
                  ? {
                      type: "tool_use" as const,
                      tool_use_id: data.id || data.tool_use_id,
                      name: data.name,
                      input: data.input,
                    }
                  : {
                      type: "tool_result" as const,
                      // Agent sends "tool_id" not "tool_use_id", and "base64_image" not "image"
                      tool_use_id: data.tool_id || data.tool_use_id || data.id,
                      output: data.output || data.content || "",
                      image: data.base64_image || data.image,
                    };

              if (!prev) {
                return {
                  id: `streaming-${Date.now()}`,
                  session_id: sessionId,
                  role: "ASSISTANT",
                  content: null,
                  parts: [newPart],
                  metadata: {},
                  created_at: new Date().toISOString(),
                  isStreaming: true,
                };
              }
              return {
                ...prev,
                parts: [...(prev.parts || []), newPart],
              };
            });
          } else if (type === "file_transfer") {
            setStreamingMessage((prev) => {
              const newPart = {
                type: "file_transfer",
                ...data,
              };

              if (!prev) {
                return {
                  id: `streaming-${Date.now()}`,
                  session_id: sessionId,
                  role: "ASSISTANT",
                  content: null,
                  parts: [newPart],
                  metadata: {},
                  created_at: new Date().toISOString(),
                  isStreaming: true,
                };
              }
              return {
                ...prev,
                parts: [...(prev.parts || []), newPart],
              };
            });
          } else if (type === "complete") {
            // Agent finished - the message event should follow with saved message
            // Mark streaming as complete but keep showing until message arrives
            setStreamingMessage((prev) =>
              prev ? { ...prev, isStreaming: false } : null
            );
          } else if (type === "connected") {
            setCurrentSession((prev) => (prev ? { ...prev, ...data } : null));
          } else if (type === "session_updated") {
            // Handle session update from backend (e.g., title change from agent)
            const updatedData = data as { title?: string };
            if (updatedData.title) {
              setSessions((prev) =>
                prev.map((s) =>
                  s.id === sessionId ? { ...s, title: updatedData.title! } : s
                )
              );
              setCurrentSession((prev) =>
                prev && prev.id === sessionId
                  ? { ...prev, title: updatedData.title! }
                  : prev
              );
            }
          } else if (type === "agent_busy") {
            // Agent is currently processing - buffered events will follow
            // This indicates we reconnected to an active agent task
            console.log(
              "Agent is busy processing, replaying buffered events..."
            );
          } else if (type === "error") {
            setError(typeof data === "string" ? data : JSON.stringify(data));
            setConnectionStatus("error");
          } else if (type === "session_deleted") {
            disconnect();
            setCurrentSession(null);
            setMessages([]);
            setStreamingMessage(null);
            setStreamEvents([]);
            setSessions((prev) => prev.filter((s) => s.id !== sessionId));
          } else if (type === "system") {
            // System messages go to streamEvents - deduplicate by content
            setStreamEvents((prev) => {
              const content = (data as any)?.content || JSON.stringify(data);
              const alreadyExists = prev.some(
                (e) =>
                  e.type === "system" &&
                  ((e.data as any)?.content || JSON.stringify(e.data)) ===
                    content
              );
              if (alreadyExists) return prev;
              return [...prev, { type, data }];
            });
          } else {
            // Other events (content, thinking, etc.) - add to stream events for now
            setStreamEvents((prev) => [...prev, { type, data }]);
          }
        } catch (e) {
          console.error("Failed to parse SSE message", e);
        }
      };

      eventSource.onerror = (e) => {
        console.error("SSE error", e);
        setConnectionStatus("error");
        // EventSource will auto-reconnect, but we may want to close on certain errors
      };
    },
    [disconnect]
  );

  const sendMessage = async (content: string) => {
    if (!currentSession?.id) {
      setError("No active session");
      return;
    }

    if (connectionStatus !== "connected") {
      setError("Connection not ready");
      return;
    }

    try {
      // Send message via REST API
      const savedMessage = await api.sendMessage(currentSession.id, content);

      // Add the message to local state (with deduplication in case it also comes via stream)
      setMessages((prev) => {
        const exists = prev.some((m) => m.id === savedMessage.id);
        if (exists) return prev;
        return [...prev, savedMessage as unknown as Message];
      });

      // Touch session when sending a message
      touchSession();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send message");
    }
  };

  // Auto-connect when currentSession changes
  useEffect(() => {
    if (!currentSession?.id) {
      disconnect();
      return;
    }

    // Immediately touch to reset timer when entering session
    touchSession();

    // Small delay to let component settle before connecting
    const timer = setTimeout(() => {
      connect(currentSession.id);
    }, 100);

    // Touch session every 30 seconds to keep timer from counting down
    touchIntervalRef.current = window.setInterval(() => {
      touchSession();
    }, 30000);

    return () => {
      clearTimeout(timer);

      if (touchIntervalRef.current) {
        clearInterval(touchIntervalRef.current);
      }
      disconnect();
    };
  }, [currentSession?.id, connect, disconnect, touchSession]);

  const updateSession = async (
    sessionId: string,
    data: { is_keep_alive: boolean }
  ) => {
    try {
      const updated = await api.updateSession(sessionId, data);
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? updated : s))
      );
      if (currentSession?.id === sessionId) {
        setCurrentSession(updated);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update session");
    }
  };

  return {
    sessions,
    currentSession,
    messages,
    streamingMessage,
    loading,
    error,
    streamEvents,
    connectionStatus,
    fetchSessions,
    createSession,
    selectSession,
    deleteSession,
    renameSession,
    restartSession,
    updateSession,
    sendMessage,
    touchSession,
    startStream: () => {},
    stopStream: disconnect,
    clearStreamEvents: () => setStreamEvents([]),
    clearError: () => setError(null),
  };
}
