import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { Lock, Unlock, Timer } from "lucide-react";
import { Button } from "@/components/ui/button";

interface SessionTimerProps {
  createdAt: string;
  lastActiveAt?: string;
  isKeepAlive?: boolean;
  onExpire: () => void;
  onToggleKeepAlive?: (keepAlive: boolean) => void;
  className?: string; // Add className prop
}

export function SessionTimer({
  createdAt,
  lastActiveAt,
  isKeepAlive,
  onExpire,
  onToggleKeepAlive,
  className,
}: SessionTimerProps) {
  const [timeLeft, setTimeLeft] = useState<string>("");
  const [percentLeft, setPercentLeft] = useState(100);

  useEffect(() => {
    if (isKeepAlive) {
      setTimeLeft("∞");
      setPercentLeft(100);
      return;
    }

    const calculateTime = () => {
      // Use lastActiveAt if available, otherwise createdAt
      const startTimeStr = lastActiveAt || createdAt;
      const start = new Date(startTimeStr).getTime();
      const now = new Date().getTime();
      // 10 minutes idle timeout
      const duration = 10 * 60 * 1000;
      const end = start + duration;
      const remaining = end - now;

      if (remaining <= 0) {
        setTimeLeft("00:00");
        setPercentLeft(0);
        onExpire();
        return;
      }

      const minutes = Math.floor(remaining / 60000);
      const seconds = Math.floor((remaining % 60000) / 1000);

      setTimeLeft(
        `${minutes.toString().padStart(2, "0")}:${seconds
          .toString()
          .padStart(2, "0")}`
      );
      setPercentLeft((remaining / duration) * 100);
    };

    calculateTime();
    const interval = setInterval(calculateTime, 1000);
    return () => clearInterval(interval);
  }, [createdAt, lastActiveAt, isKeepAlive, onExpire]);

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 p-2 rounded-md border bg-card text-card-foreground shadow-sm min-w-[110px]",
        className
      )}
      title={
        isKeepAlive
          ? "Session kept alive"
          : "Session auto-concludes in 10 minutes of inactivity"
      }
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 font-mono text-sm font-medium">
          <Timer className="h-3.5 w-3.5 opacity-70" />
          {timeLeft}
        </div>

        {onToggleKeepAlive && (
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-6 w-6 hover:bg-accent",
              isKeepAlive && "text-primary"
            )}
            onClick={() => onToggleKeepAlive(!isKeepAlive)}
            title={isKeepAlive ? "Disable keep-alive" : "Enable keep-alive"}
          >
            {isKeepAlive ? (
              <Lock className="h-3 w-3" />
            ) : (
              <Unlock className="h-3 w-3 opacity-50" />
            )}
          </Button>
        )}
      </div>

      {!isKeepAlive && (
        <div className="h-1 w-full bg-muted rounded-full overflow-hidden">
          <div
            className={cn(
              "h-full transition-all duration-1000 ease-linear",
              percentLeft < 20 ? "bg-destructive" : "bg-primary"
            )}
            style={{ width: `${percentLeft}%` }}
          />
        </div>
      )}
    </div>
  );
}
