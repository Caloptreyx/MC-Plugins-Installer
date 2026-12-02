import type { ComponentProps } from 'react';
import Markdown, { type Components } from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize from 'rehype-sanitize';
import remarkGfm from 'remark-gfm';
import { markdownComponents } from '@/providers/TranslationProvider.tsx';
import { safeHref } from '../../lib/fileRules.ts';
import { stripHtmlIndentation } from '../../lib/format.ts';

// Descriptions are written by plugin authors: images and links must be absolute http(s) URLs, and images never send
// the panel as referrer.
const components: Components = {
  ...markdownComponents,
  img: ({ node: _node, src, ...props }: ComponentProps<'img'> & { node?: unknown }) => {
    const safe = safeHref(src);
    return safe ? <img {...props} src={safe} referrerPolicy='no-referrer' loading='lazy' /> : null;
  },
  a: ({ node: _node, href, children, ...props }: ComponentProps<'a'> & { node?: unknown }) => {
    const safe = safeHref(href);
    return safe ? (
      <a {...props} href={safe} target='_blank' rel='noopener noreferrer'>
        {children}
      </a>
    ) : (
      <span>{children}</span>
    );
  },
};

/**
 * Renders Modrinth/Hangar Markdown or CurseForge HTML through a sanitizing Markdown renderer.
 * Indentation outside `<pre>`/`<code>` is stripped from HTML so nested tags are not mistaken for Markdown code blocks.
 */
export default function RichText({ content, format }: { content: string; format: 'markdown' | 'html' }) {
  const source = format === 'html' ? stripHtmlIndentation(content) : content;

  return (
    <div className='mcpi-rich-text'>
      <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={components}>
        {source}
      </Markdown>
    </div>
  );
}
