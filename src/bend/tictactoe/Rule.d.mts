type Cell = Readonly<{$: "Empty" | "Cross" | "Nought"}>;
declare const Rule: Readonly<{place(cell: Cell, mark: Cell): Cell}>;
export default Rule;
