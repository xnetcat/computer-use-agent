import { useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { cn } from "@/lib/utils";
import {
  Monitor,
  ExternalLink,
  Loader2,
  CheckCircle,
  AlertCircle,
  RefreshCw,
} from "lucide-react";
import { Button } from "@/components/ui/button";

interface VNCViewerProps {
  vncPort: number | null;
  novncPort: number | null;
  novncUrl: string | null;
  sessionId: string | null;
  sessionStatus?: string;
  onRestart?: () => void;
}

export function VNCViewer({
  vncPort,
  novncPort,
  novncUrl,
  sessionId,
  sessionStatus,
  onRestart,
}: VNCViewerProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [isReady, setIsReady] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const isConcluded = sessionStatus === "CONCLUDED";
  const isError = sessionStatus === "ERROR";

  useEffect(() => {
    setIsReady(false);
    setIsLoading(true);
    if (!sessionId || isConcluded) return;

    let mounted = true;
    const pollHealth = async () => {
      try {
        const data = await api.checkAgentHealth(sessionId);
        if (data.healthy && mounted) {
          setIsReady(true);
          setIsLoading(false);
          return;
        }
      } catch (e) {
        // Ignore errors and retry
      }

      if (mounted) {
        setTimeout(pollHealth, 1000);
      }
    };

    pollHealth();

    return () => {
      mounted = false;
    };
  }, [sessionId, isConcluded]);

  const [mixedContentError, setMixedContentError] = useState(false);

  useEffect(() => {
    // Reset iframe and error when session changes and is ready
    if (iframeRef.current && isReady && novncUrl) {
      setMixedContentError(false);
      setIsLoading(true);

      // Check for Mixed Content (HTTPS -> HTTP)
      if (
        window.location.protocol === "https:" &&
        novncUrl.startsWith("http:")
      ) {
        setMixedContentError(true);
      }

      // Use the URL from the API, which handles environment differences
      // Add path=websockify to ensure noVNC finds the socket
      iframeRef.current.src = `${novncUrl}?autoconnect=true&resize=scale&path=websockify&reconnect=true`;

      // Hide loading after iframe loads
      const iframe = iframeRef.current;
      const handleLoad = () => {
        setIsLoading(false);
      };

      const handleError = () => {
        setIsLoading(false);
        // If error occurs, it might be mixed content
        if (
          window.location.protocol === "https:" &&
          novncUrl.startsWith("http:")
        ) {
          setMixedContentError(true);
        }
      };

      iframe.addEventListener("load", handleLoad);
      iframe.addEventListener("error", handleError);

      return () => {
        iframe.removeEventListener("load", handleLoad);
        iframe.removeEventListener("error", handleError);
      };
    }
  }, [novncUrl, sessionId, isReady]);

  if (!sessionId) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-muted/10 text-muted-foreground p-8 text-center rounded-lg border border-dashed border-border/50">
        <div className="h-16 w-16 rounded-full bg-muted/20 flex items-center justify-center mb-4">
          <Monitor className="h-8 w-8 opacity-50" />
        </div>
        <div className="font-semibold text-lg">No Session Selected</div>
        <div className="text-sm mt-1">
          Select or create a session to view the desktop
        </div>
      </div>
    );
  }

  // Show concluded message for ended sessions
  if (isConcluded) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-muted/10 text-muted-foreground p-8 text-center rounded-lg border border-dashed border-border/50">
        <div className="h-16 w-16 rounded-full bg-green-500/10 flex items-center justify-center mb-4">
          <CheckCircle className="h-8 w-8 text-green-500" />
        </div>
        <div className="font-semibold text-lg">Session Concluded</div>
        <div className="text-sm mt-1">
          This session has ended. View the chat history on the right.
        </div>
      </div>
    );
  }

  // Show error message with restart button for failed sessions
  if (isError) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-destructive/5 text-muted-foreground p-8 text-center rounded-lg border border-dashed border-destructive/30">
        <div className="h-16 w-16 rounded-full bg-destructive/10 flex items-center justify-center mb-4">
          <AlertCircle className="h-8 w-8 text-destructive" />
        </div>
        <div className="font-semibold text-lg text-destructive">
          Agent Error
        </div>
        <div className="text-sm mt-1 mb-4">
          The agent container has stopped unexpectedly.
        </div>
        {onRestart && (
          <Button onClick={onRestart} variant="outline" className="gap-2">
            <RefreshCw className="h-4 w-4" />
            Restart Agent
          </Button>
        )}
      </div>
    );
  }

  if (!novncPort || !isReady) {
    return (
      <div className="flex flex-col items-center justify-center h-full bg-background rounded-lg border border-border/50">
        <Loader2 className="h-8 w-8 animate-spin text-primary mb-4" />
        <div className="font-medium">
          {novncPort
            ? "Waiting for agent to start..."
            : "Starting agent container..."}
        </div>
        <div className="text-sm text-muted-foreground mt-1">
          This may take a few moments
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex flex-col w-full h-full bg-black rounded-lg overflow-hidden border border-border/20 shadow-md group">
      <div className="absolute top-0 left-0 right-0 z-10 flex items-center justify-between p-2 bg-black/70 backdrop-blur text-xs text-white/90 border-b border-white/10 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
        <span className="flex items-center gap-2">
          <span className="relative flex h-2 w-2">
            <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75"></span>
            <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500"></span>
          </span>
          Connected to VNC (port {vncPort})
        </span>
        {novncUrl && (
          <a
            href={novncUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1 hover:text-white transition-colors"
          >
            <span>Open in new tab</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        )}
      </div>

      {mixedContentError && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/90 p-8 text-center">
          <AlertCircle className="h-12 w-12 text-yellow-500 mb-4" />
          <h3 className="text-xl font-bold text-white mb-2">
            Connection Blocked (Mixed Content)
          </h3>
          <p className="text-white/80 max-w-md mb-6">
            Your browser blocked the desktop connection because you are
            accessing this site via HTTPS but the desktop stream is HTTP.
          </p>
          <div className="flex flex-col gap-3">
            <Button
              variant="default"
              className="bg-yellow-600 hover:bg-yellow-700 text-white"
              onClick={() =>
                (window.location.href = window.location.href.replace(
                  "https:",
                  "http:"
                ))
              }
            >
              Switch to HTTP
            </Button>
            <a
              href={novncUrl || "#"}
              target="_blank"
              rel="noopener noreferrer"
              className="text-white/60 hover:text-white text-sm hover:underline"
            >
              Opening in a new tab might work
            </a>
          </div>
        </div>
      )}

      {isLoading && !mixedContentError && (
        <div className="absolute inset-0 z-0 flex flex-col items-center justify-center bg-background/50 backdrop-blur text-foreground">
          <Loader2 className="h-8 w-8 animate-spin text-primary mb-2" />
          <div>Loading desktop...</div>
        </div>
      )}

      <iframe
        ref={iframeRef}
        title="VNC Desktop"
        className={cn(
          "w-full h-full border-0",
          isLoading
            ? "opacity-0"
            : "opacity-100 transition-opacity duration-300"
        )}
        allowFullScreen
      />
    </div>
  );
}
