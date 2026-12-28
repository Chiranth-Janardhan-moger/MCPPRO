import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = {
  title: 'About MCPPro',
  description: 'How MCPPro retrieves document context and uses connected tools.',
};

export default function AboutPage() {
  return (
    <section aria-labelledby="about-title" className="mx-auto max-w-3xl space-y-8 px-6 py-16 sm:py-24">
      <div className="space-y-4">
        <h1 id="about-title" className="text-4xl font-bold tracking-tight">About MCPPro</h1>
        <p className="text-lg text-muted-foreground">
          MCPPro lets you ask questions about indexed documents and work with tools connected through the Model Context Protocol.
        </p>
      </div>
      <section className="space-y-3">
        <h2 className="text-2xl font-semibold">How it works</h2>
        <p>The backend extracts text from supported documents, splits it into chunks, and indexes those chunks for retrieval. The chat interface can use that context to answer questions and point you back to source passages.</p>
        <p>Available models, tools, and upload permissions depend on how the workspace is configured.</p>
      </section>
      <Link href="/chat" className="inline-flex rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4">
        Open chat
      </Link>
    </section>
  );
}
