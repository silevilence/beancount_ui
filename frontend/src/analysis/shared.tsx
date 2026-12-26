import { useEffect, useId, useRef, type ReactNode } from "react";
const paths = {
  right: "m9 6 6 6-6 6",
  down: "m6 9 6 6 6-6",
  up: "M12 20V4M5 11l7-7 7 7",
  plus: "M12 4v16M4 12h16",
  spark:
    "M10 3Q11 12 19 13Q11 14 10 22Q9 14 1 13Q9 12 10 3Z M19 1V8 M15.5 4.5H22.5",
  shield: "M12 2 3 6v5q1 8 9 11 8-3 9-11V6Z M8 12l3 3 5-6",
  db: "M3 6a9 4 0 1 0 18 0 9 4 0 0 0-18 0v12a9 4 0 0 0 18 0V6 M3 12a9 4 0 0 0 18 0",
  history: "M3 5v5h5 M3 10a9 9 0 1 1 1 7 M12 7v6l3 2",
  eye: "M2 12Q12-4 22 12Q12 28 2 12Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  table: "M3 4h18v16H3z M3 10h18 M3 15h18 M10 10v10",
  chart: "M3 3v18h18 M8 16v-5 M13 16V5 M18 16V9",
  calendar: "M4 5h16v16H4z M8 3v4 M16 3v4 M4 10h16",
  check: "m4 12 5 5L20 6",
  close: "m5 5 14 14M5 19 19 5",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  sliders:
    "M3 7h4m5 0h9M3 17h10m5 0h3M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  save: "M5 21V4q0-1 1-1h12q1 0 1 1v17l-7-5Z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  file: "M5 3h9l5 5v13H5ZM14 3v6h5M9 13h6M9 17h4",
  stop: "M5 5h14v14H5Z",
  dots: "M4 12h1m6 0h1m6 0h1",
  terminal:
    "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Z M7 9l3 3-3 3m6 0h4",
  rise: "m3 17 6-6 4 4 8-9m-7 0h7v7",
  warn: "M12 3 2 21h20z M12 10v4m0 3v.1",
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg className="ar-icon" aria-hidden="true" viewBox="0 0 24 24">
      <path d={paths[name]} />
    </svg>
  );
}

export function Dialog({
  title,
  children,
  close,
  actions,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  actions?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="ar-dialog"
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <header>
        <h2 id={id}>{title}</h2>
        <button
          type="button"
          className="ar-quiet"
          onClick={close}
          aria-label="关闭"
        >
          <Icon name="close" />
        </button>
      </header>
      <div className="ar-modal-body">{children}</div>
      {actions && <div className="ar-actions">{actions}</div>}
    </dialog>
  );
}
