import type { ReactNode } from 'react';

function safeHref(value: string): string | undefined {
  try {
    const url = new URL(value, window.location.origin);
    if (url.protocol === 'https:' || url.protocol === 'http:') return value;
  } catch {
    return undefined;
  }
  return undefined;
}

function renderInline(text: string): ReactNode[] {
  const pattern = /(\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*)/g;
  const result: ReactNode[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    if (match.index > cursor) result.push(text.slice(cursor, match.index));
    if (match[2] && match[3]) {
      const href = safeHref(match[3]);
      result.push(
        href ? (
          <a
            key={match.index}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-[var(--market-primary)] underline underline-offset-2"
          >
            {match[2]}
          </a>
        ) : (
          match[0]
        ),
      );
    } else if (match[4]) {
      result.push(<strong key={match.index}>{match[4]}</strong>);
    } else if (match[5]) {
      result.push(
        <code key={match.index} className="rounded bg-black/5 px-1 py-0.5 text-[0.9em]">
          {match[5]}
        </code>,
      );
    } else if (match[6]) {
      result.push(<em key={match.index}>{match[6]}</em>);
    }
    cursor = pattern.lastIndex;
  }
  if (cursor < text.length) result.push(text.slice(cursor));
  return result;
}

export default function SafeMarkdown({ content }: { content: string }) {
  const blocks = content.split(/\n{2,}/).filter(Boolean);
  return (
    <div className="space-y-2 break-words">
      {blocks.map((block, index) => {
        const lines = block.split('\n');
        if (lines.every((line) => /^\s*[-*]\s+/.test(line))) {
          return (
            <ul key={index} className="list-disc space-y-1 pl-5">
              {lines.map((line, lineIndex) => (
                <li key={lineIndex}>{renderInline(line.replace(/^\s*[-*]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }
        const heading = block.match(/^(#{1,3})\s+(.+)$/);
        if (heading) {
          const Heading = heading[1].length === 1 ? 'h2' : 'h3';
          return (
            <Heading key={index} className="font-semibold text-[var(--market-ink)]">
              {renderInline(heading[2])}
            </Heading>
          );
        }
        return (
          <p key={index}>
            {lines.map((line, lineIndex) => (
              <span key={lineIndex}>
                {lineIndex > 0 && <br />}
                {renderInline(line)}
              </span>
            ))}
          </p>
        );
      })}
    </div>
  );
}
