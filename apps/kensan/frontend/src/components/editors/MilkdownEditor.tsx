import { useEffect, useRef, type CSSProperties } from "react";
import { Crepe } from "@milkdown/crepe";
import { editorViewCtx, serializerCtx } from "@milkdown/kit/core";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { $prose } from "@milkdown/kit/utils";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/frame.css";

// Milkdown(Crepe): remark ベースの WYSIWYG。## を打つとその場で見出しにレンダリング。
// kensan の標準エディタ（2026-07 に CodeMirror / TipTap から一本化。docs/refactoring_master_plan.md P2）。
// 非制御（defaultValue で初期化、編集結果は onChange で md として受け取る）。
// 内容を外から差し替えるときは key を変えて remount する（useAutosaveFile の editorKey）。
export function MilkdownEditor({
  defaultValue,
  onChange,
  placeholder,
  minHeight,
  focusDiary,
}: {
  defaultValue: string;
  onChange?: (md: string) => void;
  placeholder?: string;
  minHeight?: string;
  focusDiary?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const cbRef = useRef(onChange);
  cbRef.current = onChange;

  useEffect(() => {
    if (!ref.current) return;
    const crepe = new Crepe({
      root: ref.current,
      defaultValue,
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: placeholder ?? "", mode: "block" },
      },
    });
    // The standard markdownUpdated event is debounced by 200ms. Observe document
    // transactions immediately so leaving the editor can flush the last keystroke.
    // Initialization is excluded, so opening a file never reformats/saves it.
    let ready = false;
    crepe.editor.use(
      $prose(
        (ctx) =>
          new Plugin({
            view: () => ({
              update: (view, previous) => {
                if (ready && !previous.doc.eq(view.state.doc)) {
                  cbRef.current?.(ctx.get(serializerCtx)(view.state.doc));
                }
              },
            }),
          }),
      ),
    );
    let disposed = false;
    void crepe.create().then(() => {
      if (disposed) return;
      if (focusDiary)
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          const doc = view.state.doc;
          let start = -1,
            end = doc.content.size;
          doc.forEach((node, pos) => {
            if (node.type.name !== "heading" || node.attrs.level > 2) return;
            if (start >= 0 && end === doc.content.size) end = pos;
            else if (start < 0 && node.attrs.level === 2 && node.textContent === "日記")
              start = pos + node.nodeSize;
          });
          const tr = view.state.tr;
          if (start >= 0 && start === end) {
            const paragraph = view.state.schema.nodes.paragraph.create();
            tr.insert(end, paragraph);
            end += paragraph.nodeSize;
          }
          tr.setSelection(TextSelection.near(tr.doc.resolve(end), -1));
          view.dispatch(tr.scrollIntoView());
          view.focus();
        });
      ready = true;
    });
    return () => {
      disposed = true;
      ready = false;
      void crepe.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={ref}
      className="milkdown-host text-sm"
      style={minHeight ? ({ "--editor-min-h": minHeight } as CSSProperties) : undefined}
    />
  );
}
