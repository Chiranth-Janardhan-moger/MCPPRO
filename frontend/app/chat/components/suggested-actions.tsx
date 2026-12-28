"use client";

import { motion } from "framer-motion";
import { Button } from "@/components/ui/button";
interface SuggestedActionsProps {
  sendPrompt: (prompt: string) => void;
  disabled: boolean;
}
export function SuggestedActions({
  sendPrompt,
  disabled,
}: SuggestedActionsProps) {
  const suggestedActions = [
    {
      title: "Summarize Document",
      label: "Extract key insights and bullet points",
      action: "Summarize the main points, key findings, and action items from my uploaded document.",
    },
    {
      title: "Browse & Extract",
      label: "Navigate to a URL and fetch data",
      action: "Navigate to the site https://news.ycombinator.com and extract the top 5 stories with their URLs.",
    },
    {
      title: "Generate Chart",
      label: "Visualize data trends instantly",
      action: "Create a bar chart comparing the population of Tokyo, Delhi, Shanghai, and New York.",
    },
    {
      title: "Analyze Code",
      label: "Review structure and find bugs",
      action: "Help me review my typescript component code for potential performance bottlenecks or styling improvements.",
    },
  ];
  return (
    <div className="grid sm:grid-cols-2 gap-2 w-full pb-2">
      {suggestedActions.map((suggestedAction, index) => (
        <motion.div
          initial={{
            opacity: 0,
            y: 20,
          }}
          animate={{
            opacity: 1,
            y: 0,
          }}
          exit={{
            opacity: 0,
            y: 20,
          }}
          transition={{
            delay: 0.05 * index,
          }}
          key={`suggested-action-${suggestedAction.title}-${index}`}
          className={index > 1 ? "hidden sm:block" : "block"}
        >
          <Button
            variant="ghost"
            type="button"
            disabled={disabled}
            onClick={() => sendPrompt(suggestedAction.action)}
            className="text-left border rounded-xl px-4 py-3.5 text-sm gap-1 sm:flex-col w-full h-auto justify-start items-start sm:items-stretch"
          >
            <span className="font-medium truncate">{suggestedAction.title}</span>
            <span className="text-muted-foreground truncate">
              {suggestedAction.label}
            </span>
          </Button>
        </motion.div>
      ))}
    </div>
  );
}
