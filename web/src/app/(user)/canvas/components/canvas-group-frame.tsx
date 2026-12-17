"use client";

import type { MouseEvent } from "react";
import { GripHorizontal, Ungroup } from "lucide-react";

import { canvasThemes } from "@/lib/canvas-theme";
import { useThemeStore } from "@/stores/use-theme-store";
import type { CanvasVisualGroup } from "../utils/canvas-groups";

export function CanvasGroupFrame({ group, scale, selected, onSelect, onDragStart, onUngroup }: {
    group: CanvasVisualGroup;
    scale: number;
    selected: boolean;
    onSelect: () => void;
    onDragStart: (event: MouseEvent) => void;
    onUngroup: () => void;
}) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const { left, top, right, bottom } = group.bounds;
    const padding = 18;

    return (
        <div
            data-canvas-visual-group={group.id}
            className="pointer-events-none absolute rounded-2xl border"
            style={{
                left: left - padding, top: top - padding,
                width: right - left + padding * 2, height: bottom - top + padding * 2,
                borderWidth: 1 / scale,
                borderColor: selected ? theme.node.accent : theme.node.muted,
                background: theme.canvas.selectionFill,
            }}
        >
            <div
                className="pointer-events-auto absolute bottom-full left-0 z-[1] mb-1 flex origin-bottom-left items-stretch overflow-hidden whitespace-nowrap rounded-lg border"
                style={{ transform: `scale(${1 / scale})`, borderColor: theme.toolbar.border, background: theme.toolbar.panel, color: theme.node.text }}
                onPointerDown={(event) => {
                    if (event.button === 0) event.stopPropagation();
                }}
            >
                <button
                    type="button"
                    aria-label={`选择分组（${group.memberIds.size} 个节点）`}
                    aria-pressed={selected}
                    title="拖动以移动整个分组"
                    className="flex h-7 cursor-grab items-center gap-1.5 px-2 text-xs hover:opacity-75 focus-visible:outline focus-visible:-outline-offset-2 active:cursor-grabbing"
                    onMouseDown={onDragStart}
                    onClick={(event) => {
                        if (event.detail === 0) onSelect();
                    }}
                >
                    <GripHorizontal className="size-3.5 opacity-65" aria-hidden="true" />
                    <span>分组</span>
                    <span className="tabular-nums opacity-60">{group.memberIds.size}</span>
                </button>
                <button
                    type="button"
                    aria-label="解散分组"
                    title="解散分组，保留节点和连线"
                    className="grid w-7 cursor-pointer place-items-center border-l opacity-65 hover:opacity-100 focus-visible:outline focus-visible:-outline-offset-2"
                    style={{ borderColor: theme.toolbar.border }}
                    onClick={onUngroup}
                >
                    <Ungroup className="size-3.5" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}
