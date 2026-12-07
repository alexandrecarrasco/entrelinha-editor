import {
  useEditorEventCallback,
  useIsNodeSelected,
  useMergedDOMRefs,
  useStopEvent,
  type NodeViewComponentProps,
} from "@handlewithcare/react-prosemirror";
import { assetUrl, CALLOUT_KINDS, type CalloutKind } from "@entrelinha/schema";
import { Info, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import { createContext, useContext } from "react";

/** Whether the person may change block settings (language, callout kind, captions). */
export const EditableContext = createContext(true);

/** Sets attributes on this node view's node. */
function useSetAttrs(getPos: () => number) {
  return useEditorEventCallback((view, attrs: Record<string, unknown>) => {
    if (!view) return;
    const pos = getPos();
    const node = view.state.doc.nodeAt(pos);
    if (!node) return;
    view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }));
  });
}

/** Controls inside a node view keep their own events; ProseMirror ignores them. */
function useOwnControls() {
  useStopEvent((_view, event) => {
    const target = event.target as HTMLElement | null;
    return Boolean(target?.closest?.("[data-controls]"));
  });
}

const KIND_ICONS: Record<string, LucideIcon> = { info: Info, warning: TriangleAlert, danger: OctagonAlert };
const KIND_LABELS: Record<string, string> = { info: "Note", warning: "Warning", danger: "Danger" };

export function Callout({ children, nodeProps, ref, ...props }: NodeViewComponentProps) {
  const editable = useContext(EditableContext);
  const setAttrs = useSetAttrs(nodeProps.getPos);
  useOwnControls();
  const kind = nodeProps.node.attrs.kind as CalloutKind;
  const KindIcon = KIND_ICONS[kind] ?? Info;
  return (
    <aside {...props} ref={ref} className={`callout callout-${kind}`} data-kind={kind}>
      <div className="callout-controls" contentEditable={false} data-controls>
        <button
          type="button"
          className="callout-kind"
          aria-label={`Callout kind: ${kind}${editable ? " (click to change)" : ""}`}
          title={editable ? `${KIND_LABELS[kind]}: click to change` : KIND_LABELS[kind]}
          disabled={!editable}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setAttrs({ kind: CALLOUT_KINDS[(CALLOUT_KINDS.indexOf(kind) + 1) % CALLOUT_KINDS.length] })}
        >
          <KindIcon size={18} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      <div className="callout-body" ref={nodeProps.contentDOMRef}>
        {children}
      </div>
    </aside>
  );
}

export function CodeBlock({ children, nodeProps, ref, ...props }: NodeViewComponentProps) {
  const editable = useContext(EditableContext);
  const setAttrs = useSetAttrs(nodeProps.getPos);
  useOwnControls();
  const language = nodeProps.node.attrs.language as string;
  return (
    <div {...props} ref={ref} className="code-block">
      <div className="code-block-controls" contentEditable={false} data-controls>
        <input
          aria-label="Language"
          placeholder="language"
          value={language}
          disabled={!editable}
          onChange={(e) => setAttrs({ language: e.target.value.slice(0, 40) })}
        />
      </div>
      <pre data-language={language || undefined}>
        <code ref={nodeProps.contentDOMRef}>{children}</code>
      </pre>
    </div>
  );
}

export function Image({ nodeProps, ref, ...props }: NodeViewComponentProps) {
  const editable = useContext(EditableContext);
  const setAttrs = useSetAttrs(nodeProps.getPos);
  const selected = useIsNodeSelected();
  useOwnControls();
  const { asset_id, alt, caption } = nodeProps.node.attrs as { asset_id: string; alt: string; caption: string };
  return (
    <figure {...props} ref={ref} className={`image${selected ? " selected" : ""}`} data-asset-id={asset_id}>
      <img src={assetUrl(asset_id)} alt={alt} draggable={false} />
      <figcaption contentEditable={false} data-controls>
        {editable ? (
          <>
            <input
              className="caption"
              placeholder="Caption"
              value={caption}
              onChange={(e) => setAttrs({ caption: e.target.value })}
            />
            <input
              className="alt"
              placeholder="Alt text (for screen readers)"
              value={alt}
              onChange={(e) => setAttrs({ alt: e.target.value })}
            />
          </>
        ) : (
          caption
        )}
      </figcaption>
    </figure>
  );
}

export function Title({ children, nodeProps, ref, ...props }: NodeViewComponentProps) {
  const merged = useMergedDOMRefs(ref, nodeProps.contentDOMRef);
  const empty = nodeProps.node.content.size === 0;
  return (
    <h1 {...props} ref={merged} className={`doc-title${empty ? " empty" : ""}`} data-placeholder="Untitled">
      {children}
    </h1>
  );
}

export const nodeViewComponents = {
  callout: Callout,
  code_block: CodeBlock,
  image: Image,
  title: Title,
};
