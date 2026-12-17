import { locationForBin, type WarehouseDef } from "@/data/warehouse-bins";
import { insertPlacementLogs } from "@/lib/placement-logs";
import { supabase } from "@/lib/supabase";
import { insertTireHistory } from "@/lib/tire-history";

// Just what a move needs to know about one tire unit.
export interface TransferUnit {
  id: string;
  serialNumber: string;
  model: string;
  brand: string;
  location: string;
  createdAt: string;
}

const PAGE_SIZE = 1000;
const MOVE_CHUNK = 100;
const LOG_CHUNK = 500;

// Every warehouse-stage tire whose location starts with `locationPrefix`. Paged,
// because one response is capped at 1000 rows and a whole Row can hold more.
export async function fetchTransferUnits(locationPrefix: string): Promise<TransferUnit[]> {
  const pattern = `${locationPrefix.replace(/[\\%_]/g, (ch) => `\\${ch}`)}*`;
  const out: TransferUnit[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from("tires")
      .select("id, serial_number, model, brand, location, created_at")
      .eq("current_stage", "warehouse")
      .like("location", pattern)
      .order("id", { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      out.push({
        id: r.id as string,
        serialNumber: r.serial_number as string,
        model: r.model as string,
        brand: (r.brand as string | null) ?? "",
        location: r.location as string,
        createdAt: r.created_at as string,
      });
    }
    if (!data || data.length < PAGE_SIZE) return out;
  }
}

export interface TransferResult {
  moved: number;
  // Units that were no longer where they were read from, so were left alone.
  skipped: number;
  // Set when the move itself stopped part-way.
  error: string | null;
  // Set when tyres moved but the movement records could not be written.
  logError: string | null;
}

// Moves these exact units to one bin. Each update re-asserts the unit's old
// location and stage, so a tire that was picked, deleted or moved on another
// device in the meantime is skipped rather than overwritten.
export async function transferUnits(
  units: TransferUnit[],
  destination: WarehouseDef,
  bin: string,
): Promise<TransferResult> {
  const to = locationForBin(destination, bin);
  const byLocation = new Map<string, TransferUnit[]>();
  for (const unit of units) {
    if (unit.location === to) continue;
    const list = byLocation.get(unit.location) ?? [];
    list.push(unit);
    byLocation.set(unit.location, list);
  }

  const moved: TransferUnit[] = [];
  let attempted = 0;
  let error: string | null = null;

  move: for (const [from, list] of byLocation) {
    for (let i = 0; i < list.length; i += MOVE_CHUNK) {
      const chunk = list.slice(i, i + MOVE_CHUNK);
      const { data, error: updateError } = await supabase
        .from("tires")
        .update({ location: to })
        .in("id", chunk.map((u) => u.id))
        .eq("location", from)
        .eq("current_stage", "warehouse")
        .select("id");
      if (updateError) {
        console.warn("tires transfer failed:", updateError.message);
        error = updateError.message;
        break move;
      }
      attempted += chunk.length;
      const done = new Set((data ?? []).map((r) => r.id as string));
      moved.push(...chunk.filter((u) => done.has(u.id)));
    }
  }

  const now = new Date().toISOString();
  const stamp = Date.now();
  const note = (u: TransferUnit) => `Transfer: ${u.model} moved from ${u.location} to ${to}`;
  const newId = (kind: string, i: number) => `${kind}-${stamp}-${i}-${Math.random().toString(36).slice(2, 7)}`;
  let logError: string | null = null;

  for (let i = 0; i < moved.length && !logError; i += LOG_CHUNK) {
    const chunk = moved.slice(i, i + LOG_CHUNK);
    const history = await insertTireHistory(
      chunk.map((u, j) => ({
        id: newId("h", i + j),
        tireId: u.id,
        stage: "warehouse",
        location: to,
        movedAt: now,
        movedBy: "Warehouse operator",
        notes: note(u),
      })),
    );
    const placements = await insertPlacementLogs(
      chunk.map((u, j) => ({
        id: newId("p", i + j),
        tireId: u.id,
        location: to,
        placedAt: now,
        placedBy: "Warehouse operator",
        notes: note(u),
      })),
    );
    logError = history.error ?? placements.error;
  }

  return { moved: moved.length, skipped: attempted - moved.length, error, logError };
}
