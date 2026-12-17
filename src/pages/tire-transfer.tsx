import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { AlertTriangle, ArrowLeftRight, CheckCircle2, Loader2, Search, Warehouse as WarehouseIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import ConfirmDialog from "@/components/confirm-dialog";
import QtyStepper from "@/components/qty-stepper";
import RequiredMark from "@/components/required-mark";
import SelectMenu from "@/components/select-menu";
import { binForLocation, locationForBin, type WarehouseDef } from "@/data/warehouse-bins";
import { fetchTransferUnits, transferUnits, type TransferUnit } from "@/lib/stock-transfer";
import { fetchWarehouseStageLocations } from "@/lib/tires";
import { fetchWarehouses } from "@/lib/warehouses";

// Position value meaning "every position in the selected Row" (source only).
const ALL_POSITIONS = "all";

const pad2 = (n: number | string) => String(Number(n)).padStart(2, "0");

const tyresLabel = (n: number) => `${n} tyre${n === 1 ? "" : "s"}`;

// "<prefix><col>-<row>"; an older bin's stand/floor suffix is ignored.
function areaCodeOf(warehouse: WarehouseDef, location: string): string | null {
  const bin = binForLocation(warehouse, location);
  if (!bin) return null;
  const [col, row] = bin.slice(warehouse.prefix.length).split("-");
  return col && row ? `${warehouse.prefix}${col}-${row}` : null;
}

async function fetchUnitsAt(warehouse: WarehouseDef, col: string, row: string): Promise<TransferUnit[]> {
  const all = row === ALL_POSITIONS;
  const code = all ? `${warehouse.prefix}${pad2(col)}-` : `${warehouse.prefix}${pad2(col)}-${pad2(row)}`;
  const units = await fetchTransferUnits(locationForBin(warehouse, code));
  return units.filter((u) => {
    const areaCode = areaCodeOf(warehouse, u.location);
    return areaCode !== null && (all ? areaCode.startsWith(code) : areaCode === code);
  });
}

interface SkuGroup {
  serialNumber: string;
  model: string;
  brand: string;
  units: TransferUnit[];
}

function groupBySku(units: TransferUnit[]): SkuGroup[] {
  const groups = new Map<string, SkuGroup>();
  // Oldest first, so a part quantity moves the oldest stock.
  for (const u of [...units].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    const group = groups.get(u.serialNumber);
    if (group) group.units.push(u);
    else groups.set(u.serialNumber, { serialNumber: u.serialNumber, model: u.model, brand: u.brand || "—", units: [u] });
  }
  return Array.from(groups.values()).sort((a, b) => a.model.localeCompare(b.model));
}

interface Source {
  warehouse: WarehouseDef;
  col: string;
  row: string;
}

const describe = (warehouse: WarehouseDef, col: string, row: string) =>
  `${warehouse.label} → Row ${pad2(col)} → ${row === ALL_POSITIONS ? "All positions" : `Position ${row}`}`;

const card = "rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3";

export default function TireTransfer() {
  const [warehouses, setWarehouses] = useState<WarehouseDef[]>([]);
  const [loadingWarehouses, setLoadingWarehouses] = useState(true);
  const [stockLocations, setStockLocations] = useState<string[]>([]);

  const [fromKey, setFromKey] = useState("");
  const [fromCol, setFromCol] = useState("");
  const [fromRow, setFromRow] = useState("");

  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [source, setSource] = useState<Source | null>(null);
  const [units, setUnits] = useState<TransferUnit[]>([]);

  const [query, setQuery] = useState("");
  // Ticked SKUs -> how many of each to move. Kept while the search box filters.
  const [selected, setSelected] = useState<Record<string, number>>({});

  const [toKey, setToKey] = useState("");
  const [toCol, setToCol] = useState("");
  const [toRow, setToRow] = useState("");

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [transferring, setTransferring] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    fetchWarehouses()
      .then(setWarehouses)
      .finally(() => setLoadingWarehouses(false));
    void fetchWarehouseStageLocations().then(setStockLocations);
  }, []);

  const fromWarehouse = warehouses.find((w) => w.key === fromKey) ?? null;
  const toWarehouse = warehouses.find((w) => w.key === toKey) ?? null;

  // Row and Position dropdown entries, labelled with what each one holds.
  const locationOptions = (warehouse: WarehouseDef | null, col: string) => {
    if (!warehouse) return { cols: [], rows: [] };
    const counts = new Map<string, number>();
    for (const location of stockLocations) {
      const areaCode = areaCodeOf(warehouse, location);
      if (areaCode) counts.set(areaCode, (counts.get(areaCode) ?? 0) + 1);
    }
    const withCount = (label: string, n: number) => (n > 0 ? `${label} · ${tyresLabel(n)}` : label);
    const countsInCol = (colNum: number) =>
      Array.from({ length: warehouse.columnRowCounts[colNum - 1] ?? 0 }, (_, i) =>
        counts.get(`${warehouse.prefix}${pad2(colNum)}-${pad2(i + 1)}`) ?? 0,
      );
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    return {
      cols: warehouse.columnRowCounts.map((_, i) => ({
        value: String(i + 1),
        label: withCount(pad2(i + 1), sum(countsInCol(i + 1))),
      })),
      rows: col
        ? countsInCol(Number(col)).map((n, i) => ({ value: String(i + 1), label: withCount(String(i + 1), n) }))
        : [],
    };
  };

  const fromOptions = locationOptions(fromWarehouse, fromCol);
  const toOptions = locationOptions(toWarehouse, toCol);

  const groups = useMemo(() => groupBySku(units), [units]);
  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter((g) => `${g.serialNumber} ${g.model} ${g.brand}`.toLowerCase().includes(q));
  }, [groups, query]);

  const selectedGroups = groups.filter((g) => selected[g.serialNumber] !== undefined);
  const chosenUnits = selectedGroups.flatMap((g) => g.units.slice(0, selected[g.serialNumber]));
  const allVisibleTicked = visibleGroups.length > 0 && visibleGroups.every((g) => selected[g.serialNumber] !== undefined);

  const toLocation =
    toWarehouse && toCol && toRow
      ? locationForBin(toWarehouse, `${toWarehouse.prefix}${pad2(toCol)}-${pad2(toRow)}`)
      : null;
  // Tyres already at the destination don't need to move.
  const movableCount = chosenUnits.filter((u) => u.location !== toLocation).length;

  const clearResults = () => {
    setSource(null);
    setUnits([]);
    setSelected({});
    setQuery("");
    setSearchError(null);
    setError(null);
    setSuccess(null);
  };

  const handleSearch = async () => {
    if (searching) return;
    if (!fromWarehouse) {
      setSearchError("Please select a warehouse.");
      return;
    }
    if (!fromCol || !fromRow) {
      setSearchError("Please select Row and Position.");
      return;
    }
    clearResults();
    setSearching(true);
    try {
      setUnits(await fetchUnitsAt(fromWarehouse, fromCol, fromRow));
      setSource({ warehouse: fromWarehouse, col: fromCol, row: fromRow });
    } catch {
      setSearchError("Something went wrong while searching stock. Please try again.");
    } finally {
      setSearching(false);
    }
  };

  const toggle = (group: SkuGroup) => {
    setSuccess(null);
    setSelected((prev) => {
      const next = { ...prev };
      if (next[group.serialNumber] === undefined) next[group.serialNumber] = group.units.length;
      else delete next[group.serialNumber];
      return next;
    });
  };

  // Ticks or unticks only what the search box is currently showing.
  const toggleAllVisible = () => {
    setSuccess(null);
    setSelected((prev) => {
      const next = { ...prev };
      for (const g of visibleGroups) {
        if (allVisibleTicked) delete next[g.serialNumber];
        else next[g.serialNumber] ??= g.units.length;
      }
      return next;
    });
  };

  const handleTransfer = async () => {
    if (transferring || !source || !toWarehouse || !toCol || !toRow || movableCount === 0) return;
    setTransferring(true);
    setError(null);
    setSuccess(null);
    const destination = describe(toWarehouse, toCol, toRow);
    try {
      const result = await transferUnits(chosenUnits, toWarehouse, `${toWarehouse.prefix}${pad2(toCol)}-${pad2(toRow)}`);
      const problems: string[] = [];
      if (result.error) problems.push(`The transfer stopped part-way: ${result.error}`);
      if (result.skipped > 0) {
        problems.push(`${tyresLabel(result.skipped)} had already changed on another device and were not moved.`);
      }
      if (result.logError) {
        problems.push(`The tyres moved, but the movement history could not be saved: ${result.logError}`);
      }
      if (problems.length > 0) setError(problems.join(" "));
      if (result.moved > 0) setSuccess(`Moved ${tyresLabel(result.moved)} to ${destination}.`);
      setSelected({});
      const [fresh, locations] = await Promise.all([
        fetchUnitsAt(source.warehouse, source.col, source.row),
        fetchWarehouseStageLocations(),
      ]);
      setUnits(fresh);
      setStockLocations(locations);
    } catch {
      setError("Something went wrong. Search this location again to see what moved.");
      setSelected({});
    } finally {
      setTransferring(false);
    }
  };

  const warehouseButtons = (activeKey: string, onPick: (key: string) => void) =>
    loadingWarehouses ? (
      <p className="text-sm text-muted-foreground flex items-center gap-2">
        <Loader2 className="size-4 animate-spin" />
        Loading warehouses…
      </p>
    ) : warehouses.length === 0 ? (
      <p className="text-sm text-muted-foreground">No warehouses set up yet.</p>
    ) : (
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {warehouses.map((w) => (
          <button
            key={w.key}
            type="button"
            onClick={() => onPick(w.key)}
            disabled={transferring}
            className={cn(
              "rounded-xl border px-4 py-3 text-sm font-medium transition-colors disabled:opacity-40",
              activeKey === w.key
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-card text-foreground hover:bg-muted",
            )}
          >
            {w.label}
          </button>
        ))}
      </div>
    );

  return (
    <div className="p-4 sm:p-6 space-y-6 max-w-xl mx-auto">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-foreground flex items-center gap-2">
          <ArrowLeftRight className="size-6 text-primary" />
          Transfer
        </h1>
        <Link
          to="/"
          className="inline-flex items-center justify-center rounded-xl border border-border bg-card px-4 py-2 text-sm font-medium text-foreground hover:bg-muted transition-colors"
        >
          Back
        </Link>
      </div>

      <div className={card}>
        <h2 className="text-base font-medium text-foreground flex items-center gap-1.5">
          <WarehouseIcon className="size-4 text-muted-foreground" />
          1. Warehouse
        </h2>
        {warehouseButtons(fromKey, (key) => {
          setFromKey(key);
          setFromCol("");
          setFromRow("");
          clearResults();
        })}
      </div>

      <div className={card}>
        <h2 className="text-base font-medium text-foreground">2. Select storage location</h2>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex gap-3 sm:contents">
            <label className="block flex-1 min-w-0 space-y-1.5">
              <span className="text-sm font-medium text-foreground">
                Select Row
                <RequiredMark />
              </span>
              <SelectMenu
                value={fromCol}
                placeholder="Select row"
                options={fromOptions.cols}
                onChange={(v) => {
                  setFromCol(v);
                  setFromRow("");
                  clearResults();
                }}
                disabled={!fromWarehouse || transferring}
              />
            </label>
            <label className="block flex-1 min-w-0 space-y-1.5">
              <span className="text-sm font-medium text-foreground">
                Select Position
                <RequiredMark />
              </span>
              <SelectMenu
                value={fromRow}
                placeholder="Select position"
                options={[{ value: ALL_POSITIONS, label: "All positions" }, ...fromOptions.rows]}
                onChange={(v) => {
                  setFromRow(v);
                  clearResults();
                }}
                disabled={!fromCol || transferring}
              />
            </label>
          </div>
          <button
            type="button"
            onClick={handleSearch}
            disabled={searching || transferring}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors shrink-0 sm:w-auto"
          >
            {searching ? <Loader2 className="size-4 animate-spin" /> : <Search className="size-4" />}
            {searching ? "Searching…" : "Search"}
          </button>
        </div>
        {searchError && (
          <p className="text-xs text-danger flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0" />
            {searchError}
          </p>
        )}
      </div>

      {success && (
        <p className="rounded-xl border border-success-border bg-success-soft px-3 py-2 text-sm text-success flex items-center gap-1.5">
          <CheckCircle2 className="size-4 shrink-0" />
          {success}
        </p>
      )}
      {error && (
        <p className="rounded-xl bg-danger-soft px-3 py-2 text-sm text-danger flex items-center gap-1.5">
          <AlertTriangle className="size-4 shrink-0" />
          {error}
        </p>
      )}

      {source && (
        <div className={card}>
          <h2 className="text-base font-medium text-foreground">3. Select tyres to transfer</h2>
          <p className="text-sm text-muted-foreground">{describe(source.warehouse, source.col, source.row)}</p>

          {groups.length === 0 ? (
            <p className="rounded-xl bg-muted p-6 text-center text-sm text-muted-foreground">No tyres in this location.</p>
          ) : (
            <>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find SKU, description or brand"
                  aria-label="Find SKU"
                  className="w-full rounded-xl border border-border bg-card py-3 pl-9 pr-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                />
              </div>

              {visibleGroups.length === 0 ? (
                <p className="text-sm text-muted-foreground">No SKU matches “{query.trim()}” here.</p>
              ) : (
                <>
                  <label className="flex items-center gap-3 px-3 text-sm font-medium text-foreground cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allVisibleTicked}
                      onChange={toggleAllVisible}
                      disabled={transferring}
                      className="size-4 shrink-0 accent-primary"
                    />
                    Select all{query.trim() ? " shown" : ""}
                  </label>
                  <ul className="divide-y divide-border rounded-xl border border-border">
                    {visibleGroups.map((g) => {
                      const qty = selected[g.serialNumber];
                      const ticked = qty !== undefined;
                      return (
                        <li key={g.serialNumber} className="px-3 py-2.5 space-y-2">
                          <label className="flex items-center gap-3 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={ticked}
                              onChange={() => toggle(g)}
                              disabled={transferring}
                              className="size-4 shrink-0 accent-primary"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-medium text-foreground truncate">{g.model}</span>
                              <span className="block text-xs text-muted-foreground truncate">
                                {g.serialNumber} · {g.brand}
                              </span>
                            </span>
                            <span className="shrink-0 text-xs text-muted-foreground">{tyresLabel(g.units.length)}</span>
                          </label>
                          {ticked && g.units.length > 1 && (
                            <div className="flex items-center gap-2 pl-7">
                              <span className="text-xs text-muted-foreground">Move</span>
                              <QtyStepper
                                value={qty}
                                min={1}
                                max={g.units.length}
                                onChange={(v) => setSelected((prev) => ({ ...prev, [g.serialNumber]: v }))}
                              />
                              <span className="text-xs text-muted-foreground">of {g.units.length}</span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}

              <p className="text-xs text-muted-foreground">
                Selected: <span className="font-medium text-foreground">{selectedGroups.length} SKU</span> ·{" "}
                {tyresLabel(chosenUnits.length)}
              </p>
            </>
          )}
        </div>
      )}

      {source && chosenUnits.length > 0 && (
        <div className={card}>
          <h2 className="text-base font-medium text-foreground">4. Transfer to</h2>
          {warehouseButtons(toKey, (key) => {
            setToKey(key);
            setToCol("");
            setToRow("");
          })}
          <div className="flex gap-3">
            <label className="block flex-1 min-w-0 space-y-1.5">
              <span className="text-sm font-medium text-foreground">
                Select Row
                <RequiredMark />
              </span>
              <SelectMenu
                value={toCol}
                placeholder="Select row"
                options={toOptions.cols}
                onChange={(v) => {
                  setToCol(v);
                  setToRow("");
                }}
                disabled={!toWarehouse || transferring}
              />
            </label>
            <label className="block flex-1 min-w-0 space-y-1.5">
              <span className="text-sm font-medium text-foreground">
                Select Position
                <RequiredMark />
              </span>
              <SelectMenu
                value={toRow}
                placeholder="Select position"
                options={toOptions.rows}
                onChange={setToRow}
                disabled={!toCol || transferring}
              />
            </label>
          </div>

          {toLocation && movableCount === 0 && (
            <p className="text-xs text-danger">The selected tyres are already at this location.</p>
          )}

          <button
            type="button"
            onClick={() => setConfirmOpen(true)}
            disabled={!toLocation || movableCount === 0 || transferring}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground hover:bg-primary-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            {transferring ? <Loader2 className="size-4 animate-spin" /> : <ArrowLeftRight className="size-4" />}
            {transferring ? "Transferring…" : `Transfer ${tyresLabel(movableCount)}`}
          </button>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title={`Transfer ${tyresLabel(movableCount)}?`}
        message={
          source && toWarehouse && toCol && toRow
            ? `From ${describe(source.warehouse, source.col, source.row)} to ${describe(toWarehouse, toCol, toRow)}.`
            : ""
        }
        confirmLabel="Transfer"
        onConfirm={() => {
          setConfirmOpen(false);
          void handleTransfer();
        }}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
