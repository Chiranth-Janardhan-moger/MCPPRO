"use client";

import { Message } from "ai";
import { memo } from "react";
import { PreviewMessage, ThinkingMessage } from "./message";
import { useScrollToBottom } from "./use-scroll-to-bottom";
import { ToolResultDisplay } from "./tool-result-display";

interface MessagesProps {
  isLoading: boolean;
  messages: Message[];
  addToolResult?: (params: { toolCallId: string; result: unknown }) => void;
}

function PureMessages({
  isLoading,
  messages,
  addToolResult,
}: MessagesProps) {
  const [messagesContainerRef, messagesEndRef] = useScrollToBottom(messages);
  const lastMessage = messages[messages.length - 1];
  const awaitingWeatherPermission = Boolean(
    lastMessage?.role === 'assistant' &&
      lastMessage?.toolInvocations?.some(
        (t) => t.toolName === 'requestLocalWeather' && t.state !== 'result'
      )
  );

  return (
    <div
      ref={messagesContainerRef as React.RefObject<HTMLDivElement>}
      className="flex flex-col min-w-0 gap-6 flex-1 pt-4"
    >
      {messages.map((message, index) => (
        <PreviewMessage
          key={message.id || index}
          message={message}
          isLoading={isLoading && index === messages.length - 1}
          addToolResult={addToolResult}
        />
      ))}

      {isLoading &&
        !awaitingWeatherPermission &&
        (lastMessage?.role === 'user' ||
          (lastMessage?.role === 'assistant' &&
            !lastMessage?.content)) && <ThinkingMessage />}

      <div ref={messagesEndRef as React.RefObject<HTMLDivElement>} />
    </div>
  );
}

export const Messages = memo(PureMessages);