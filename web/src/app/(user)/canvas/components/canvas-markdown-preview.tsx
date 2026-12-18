"use client";

import { memo, useEffect, useRef } from "react";
import ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkGfm from "remark-gfm";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";

const remarkPlugins = [remarkGfm];
const components: Components = {
    a: ({ href, children }) =>
        href && /^https?:\/\//i.test(href) ? (
            <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2"
                onDoubleClick={(event) => event.stopPropagation()}
                onMouseDown={(event) => event.stopPropagation()}
                onPointerDown={(event) => event.stopPropagation()}
            >
                {children}
            </a>
        ) : (
            <span title="仅支持 HTTP(S) 链接">{children}</span>
        ),
    img: ({ alt }) => <span title="Markdown 预览不加载图片">[{alt ? `图片：${alt}` : "图片"}]</span>,
    table: ({ children }) => (
        <div className="overflow-x-auto">
            <table className="w-full [&_:is(th,td)]:border [&_:is(th,td)]:border-current/20 [&_:is(th,td)]:px-2 [&_:is(th,td)]:py-1 [&_th]:bg-current/5">{children}</table>
        </div>
    ),
};

export default memo(function CanvasMarkdownPreview({ source, fontSize }: { source: string; fontSize: number }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const ref = useRef<HTMLElement>(null);

    useEffect(() => {
        const preview = ref.current;
        if (!preview) return;
        // The canvas cancels native wheel events before React's wheel handlers run.
        const stopWheel = (event: WheelEvent) => event.stopPropagation();
        preview.addEventListener("wheel", stopWheel, { passive: true });
        return () => preview.removeEventListener("wheel", stopWheel);
    }, []);

    return (
        <article
            ref={ref}
            aria-label="Markdown 预览内容"
            tabIndex={0}
            className={
                "thin-scrollbar h-full w-full overflow-auto overscroll-contain px-4 pb-4 leading-relaxed wrap-anywhere " +
                "[&>*+*]:mt-[0.6em] [&_:is(h1,h2,h3,h4,h5,h6)]:leading-tight [&_:is(h1,h2,h3,h4,h5,h6)]:font-semibold [&_h1]:text-[1.45em] [&_h2]:text-[1.2em] " +
                "[&_ul]:list-disc [&_ol]:list-decimal [&_:is(ul,ol)]:pl-[1.4em] [&_.contains-task-list]:list-none [&_.task-list-item>input]:mr-1.5 " +
                "[&_blockquote]:border-l-2 [&_blockquote]:border-current/25 [&_blockquote]:pl-2.5 " +
                "[&_code]:rounded [&_code]:bg-current/5 [&_code]:px-1 [&_code]:text-[0.9em] [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-current/5 [&_pre]:p-2.5 [&_pre>code]:bg-transparent [&_pre>code]:p-0"
            }
            style={{ color: theme.node.text, fontSize }}
            onKeyDown={(event) => event.stopPropagation()}
        >
            <ReactMarkdown skipHtml remarkPlugins={remarkPlugins} components={components}>
                {source}
            </ReactMarkdown>
        </article>
    );
});
