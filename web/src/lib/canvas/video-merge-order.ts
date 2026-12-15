import type { CanvasNodeData } from "@/types/canvas";

type MergeableVideoNode = Pick<CanvasNodeData, "id" | "position" | "width" | "height">;

type VisualRow<T extends MergeableVideoNode> = {
    anchorCy: number;
    minHeight: number;
    minY: number;
    items: T[];
};

const DEFAULT_VIDEO_HEIGHT = 180;
const MIN_ROW_TOLERANCE_PX = 48;

/**
 * Sort video nodes in reading order (top-to-bottom visual rows, left-to-right within each row)
 * with vertical jitter tolerance so tiny alignment offsets or stale shotIndex metadata never swap clips.
 */
export function sortVideoNodesForMerge<T extends MergeableVideoNode>(nodes: T[]): T[] {
    if (nodes.length <= 1) return [...nodes];

    const byCenterY = [...nodes].sort((left, right) => {
        const leftHeight = left.height || DEFAULT_VIDEO_HEIGHT;
        const rightHeight = right.height || DEFAULT_VIDEO_HEIGHT;
        const leftCy = left.position.y + leftHeight / 2;
        const rightCy = right.position.y + rightHeight / 2;
        return leftCy - rightCy || left.position.y - right.position.y || left.position.x - right.position.x || left.id.localeCompare(right.id);
    });

    const rows: VisualRow<T>[] = [];
    for (const node of byCenterY) {
        const height = node.height || DEFAULT_VIDEO_HEIGHT;
        const cy = node.position.y + height / 2;
        const currentRow = rows[rows.length - 1];
        if (!currentRow) {
            rows.push({ anchorCy: cy, minHeight: height, minY: node.position.y, items: [node] });
            continue;
        }
        const rowTolerance = Math.max(MIN_ROW_TOLERANCE_PX, Math.min(currentRow.minHeight, height) * 0.5);
        if (Math.abs(cy - currentRow.anchorCy) <= rowTolerance) {
            const count = currentRow.items.length;
            currentRow.anchorCy = (currentRow.anchorCy * count + cy) / (count + 1);
            currentRow.minHeight = Math.min(currentRow.minHeight, height);
            currentRow.minY = Math.min(currentRow.minY, node.position.y);
            currentRow.items.push(node);
        } else {
            rows.push({ anchorCy: cy, minHeight: height, minY: node.position.y, items: [node] });
        }
    }

    rows.sort((left, right) => left.minY - right.minY || left.anchorCy - right.anchorCy);

    return rows.flatMap((row) =>
        [...row.items].sort(
            (left, right) => left.position.x - right.position.x || left.position.y - right.position.y || left.id.localeCompare(right.id),
        ),
    );
}
