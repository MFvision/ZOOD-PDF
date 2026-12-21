import { useRef } from 'react';
import type { MouseEvent } from 'react';
import type { RemoteDocument } from '../core/client';
import { useFormRuntime } from '../forms/FormRuntime';
import { useT } from '../i18n/useT';
import { useAppDispatch, useAppState, useServices } from '../state/AppContext';
import { AddTextEditor } from './AddTextEditor';
import { paragraphRect } from './geometry';
import { ParagraphEditor } from './ParagraphEditor';
import { useParagraphs } from './useParagraphs';

interface EditLayerProps {
  document: RemoteDocument;
  /** 0-based page index, as the core numbers pages. */
  index: number;
  /** CSS px per PDF point at the current zoom. */
  scale: number;
}

/**
 * Edit mode over one page: a hit target per paragraph, and the in-place editor
 * for the one being edited.
 *
 * Each target is a real `<button>`, so Tab reaches every paragraph and Enter
 * opens it without a pointer. Geometry is physical page space, hence the
 * `direction: ltr` container, exactly like the selectable text layer.
 */
export function EditLayer({ document, index, scale }: EditLayerProps) {
  const t = useT();
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { commitParagraph, addText } = useServices();
  const layer = useRef<HTMLDivElement | null>(null);
  const revision = state.edit.pageRevisions[index] ?? 0;
  const paragraphs = useParagraphs(document, index, revision);
  const editing = state.edit.editing?.page === index ? state.edit.editing.paragraphIndex : null;
  const { placing, adding, addSize, busy } = state.edit;
  const addingHere = adding?.page === index ? adding : null;
  // The form's fields on this page. A field's value is the field's, not the
  // page's text: a click on one says where it is filled in, rather than open
  // the paragraph editor on the words around it (the owner's HR form,
  // 2026-12-21, where a click on a drop-down opened "Manager score 5 …").
  const { model } = useFormRuntime();
  const fieldRects = (model?.fields ?? []).flatMap((field) =>
    field.widgets.filter((widget) => widget.page === index).map((widget) => ({ name: field.name, rect: widget.rect })),
  );

  // A page with no paragraphs — a scan, say — can still take new text, so the
  // layer is only empty when there is nothing at all to offer.
  if ((!paragraphs || paragraphs.length === 0) && fieldRects.length === 0 && !placing && !addingHere) return null;

  /** Turns a click inside the overlay into page points. */
  const pointAt = (event: MouseEvent<HTMLDivElement>) => {
    const box = layer.current?.getBoundingClientRect();
    if (!box) return null;
    return { x: (event.clientX - box.left) / scale, y: (event.clientY - box.top) / scale };
  };

  return (
    <div className="edit-layer" ref={layer}>
      {placing && (
        <div
          className="edit-place-target"
          role="button"
          tabIndex={0}
          aria-label={t('edit.placeHere')}
          onClick={(event) => {
            const point = pointAt(event);
            if (point) dispatch({ type: 'EDIT_ADD_AT', page: index, x: point.x, y: point.y });
          }}
          onKeyDown={(event) => {
            // Without a pointer, Enter drops the box in the middle of the page.
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            const box = layer.current?.getBoundingClientRect();
            if (!box) return;
            dispatch({
              type: 'EDIT_ADD_AT',
              page: index,
              x: box.width / 2 / scale,
              y: box.height / 2 / scale,
            });
          }}
        />
      )}
      {addingHere && (
        <AddTextEditor
          left={addingHere.x * scale}
          top={addingHere.y * scale}
          size={addSize * scale}
          busy={busy}
          onCancel={() => dispatch({ type: 'EDIT_CANCEL' })}
          onCommit={(text) => void addText(index, addingHere.x, addingHere.y, addSize, text)}
        />
      )}
      {(paragraphs ?? []).map((paragraph) => {
        if (paragraph.index === editing) {
          return (
            <ParagraphEditor
              key={paragraph.index}
              paragraph={paragraph}
              scale={scale}
              busy={state.edit.busy}
              onCancel={() => dispatch({ type: 'EDIT_CANCEL' })}
              onCommit={(text) =>
                void commitParagraph({
                  page: index,
                  paragraphIndex: paragraph.index,
                  before: paragraph.text,
                  after: text,
                })
              }
            />
          );
        }
        const rect = paragraphRect(paragraph, scale);
        return (
          <button
            key={paragraph.index}
            type="button"
            className="edit-box"
            // The label carries the text, so the paragraph is identifiable
            // without sight; the number alone would not be.
            aria-label={t('edit.openParagraph', {
              index: paragraph.index + 1,
              text: paragraph.text,
            })}
            title={t('edit.openParagraphShort', { index: paragraph.index + 1 })}
            disabled={editing !== null || state.edit.busy}
            style={{
              insetInlineStart: rect.inlineStart,
              insetBlockStart: rect.blockStart,
              inlineSize: rect.inlineSize,
              blockSize: rect.blockSize,
            }}
            onClick={() =>
              dispatch({ type: 'EDIT_OPEN', page: index, paragraphIndex: paragraph.index })
            }
          />
        );
      })}
      {/* After the paragraphs, so a field sits above a label's box that reaches it. */}
      {!placing &&
        fieldRects.map(({ name, rect: [x0, top, x1, bottom] }, n) => (
          <button
            key={`field-${n}`}
            type="button"
            className="edit-field"
            data-field={name}
            aria-label={t('edit.formField')}
            title={t('edit.formField')}
            disabled={editing !== null || state.edit.busy}
            style={{
              insetInlineStart: Math.min(x0, x1) * scale,
              insetBlockStart: Math.min(top, bottom) * scale,
              inlineSize: Math.abs(x1 - x0) * scale,
              blockSize: Math.abs(bottom - top) * scale,
            }}
            onClick={() => dispatch({ type: 'TOAST', key: 'edit.formFieldHint' })}
          />
        ))}
    </div>
  );
}
