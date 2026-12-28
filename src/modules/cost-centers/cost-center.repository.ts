import { Injectable } from "@nestjs/common";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";

type Row = Record<string, unknown>;

const TABLE = "Organisation.CostCenterTbl";

@Injectable()
export class CostCenterRepository extends BaseRepository {
  constructor(db: DatabaseService) { super(db); }

  async page(orgUID: number, search: string, limit: number, offset: number): Promise<{ rows: Row[]; total: number }> {
    const base = () => {
      const qb = this.read(TABLE).where({ OrgUID: orgUID, IsDeleted: 0 });
      if (search) this.whereAnyLike(qb, ["Name", "Description"], search);
      return qb;
    };
    const [rows, count] = await Promise.all([
      base().select("CostCenterUID as TablePrimaryUID", "CostCenterUID", "Name", "Description", "IsActive", "IsDefault")
            .orderBy([{ column: "IsDefault", order: "desc" }, { column: "Name", order: "asc" }]).limit(limit).offset(offset),
      base().count({ cnt: "*" }).first(),
    ]);
    return { rows: (rows as Row[]).map(CostCenterRepository.bits), total: Number((count as any)?.cnt ?? 0) };
  }

  list(orgUID: number): Promise<Row[]> {
    return this.read(TABLE).select("CostCenterUID", "Name", "IsDefault")
      .where({ OrgUID: orgUID, IsDeleted: 0, IsActive: 1 })
      .orderBy([{ column: "IsDefault", order: "desc" }, { column: "Name", order: "asc" }]);
  }

  async setDefault(orgUID: number, uid: number, updatedBy: number): Promise<void> {
    const now = new Date().toISOString().slice(0, 19).replace("T", " ");
    await this.db.write(TABLE).where({ OrgUID: orgUID, IsDeleted: 0 }).update({ IsDefault: 0, UpdatedBy: updatedBy, UpdatedOn: now });
    await this.db.write(TABLE).where({ CostCenterUID: uid, OrgUID: orgUID, IsDeleted: 0 }).update({ IsDefault: 1, UpdatedBy: updatedBy, UpdatedOn: now });
  }

  async hasAny(orgUID: number): Promise<boolean> {
    const row = await this.read(TABLE).count({ cnt: "*" }).where({ OrgUID: orgUID, IsDeleted: 0 }).first();
    return Number((row as any)?.cnt ?? 0) > 0;
  }

  find(orgUID: number, uid: number): Promise<Row | undefined> {
    return this.read(TABLE).select("CostCenterUID", "OrgUID").where({ CostCenterUID: uid, OrgUID: orgUID, IsDeleted: 0 }).first();
  }

  async insert(data: Row): Promise<number> {
    const [id] = await this.db.write(TABLE).insert(data);
    return Number(id);
  }

  update(orgUID: number, uid: number, data: Row): Promise<number> {
    return this.db.write(TABLE).where({ CostCenterUID: uid, OrgUID: orgUID, IsDeleted: 0 }).update(data);
  }

  async report(orgUID: number, dateFrom: string, dateTo: string): Promise<Row[]> {
    const live = `IsDeleted = 0 AND IsActive = 1 AND DocStatus NOT IN ('Draft','Cancelled','Rejected')`;
    const [invRows, purRows, expRows, incRows, ccRows] = await Promise.all([
      this._rptRows(`SELECT CostCenterUID, COALESCE(SUM(NetAmount),0) AS Amt FROM \`Transaction\`.TransactionsTbl WHERE OrgUID = ? AND ModuleUID = 103 AND ${live} AND TransDate BETWEEN ? AND ? GROUP BY CostCenterUID`, [orgUID, dateFrom, dateTo]),
      this._rptRows(`SELECT CostCenterUID, COALESCE(SUM(NetAmount),0) AS Amt FROM \`Transaction\`.TransactionsTbl WHERE OrgUID = ? AND ModuleUID = 105 AND ${live} AND TransDate BETWEEN ? AND ? GROUP BY CostCenterUID`, [orgUID, dateFrom, dateTo]),
      this._rptRows(`SELECT CostCenterUID, COALESCE(SUM(NetAmount),0) AS Amt FROM \`Transaction\`.ExpensesTbl WHERE OrgUID = ? AND ${live} AND ExpenseDate BETWEEN ? AND ? GROUP BY CostCenterUID`, [orgUID, dateFrom, dateTo]),
      this._rptRows(`SELECT CostCenterUID, COALESCE(SUM(NetAmount),0) AS Amt FROM \`Transaction\`.IndirectIncomeTbl WHERE OrgUID = ? AND ${live} AND IncomeDate BETWEEN ? AND ? GROUP BY CostCenterUID`, [orgUID, dateFrom, dateTo]),
      this.list(orgUID),
    ]);

    const map = new Map<string, { income: number; expenditure: number }>();
    const slot = (key: string) => { if (!map.has(key)) map.set(key, { income: 0, expenditure: 0 }); return map.get(key)!; };
    const key  = (r: Row) => r.CostCenterUID == null ? "null" : String(r.CostCenterUID);

    for (const r of invRows) slot(key(r)).income      += Number(r.Amt);
    for (const r of incRows) slot(key(r)).income      += Number(r.Amt);
    for (const r of purRows) slot(key(r)).expenditure += Number(r.Amt);
    for (const r of expRows) slot(key(r)).expenditure += Number(r.Amt);

    const nameMap = new Map<string, string>(ccRows.map(r => [String(r.CostCenterUID), String(r.Name)]));

    const result: Row[] = [];
    for (const [k, val] of map.entries()) {
      const uid  = k === "null" ? null : Number(k);
      const name = k === "null" ? "Unassigned" : (nameMap.get(k) ?? "Deleted");
      result.push({ CostCenterUID: uid, Name: name, Income: +val.income.toFixed(4), Expenditure: +val.expenditure.toFixed(4), Net: +(val.income - val.expenditure).toFixed(4) });
    }
    result.sort((a, b) => {
      if (a.CostCenterUID === null) return 1;
      if (b.CostCenterUID === null) return -1;
      return String(a.Name).localeCompare(String(b.Name));
    });
    return result;
  }

  private async _rptRows(sql: string, bindings: (string | number)[]): Promise<Row[]> {
    const [rows] = await this.read.raw(sql, bindings);
    return rows as Row[];
  }

  static bits(row: Row): Row {
    for (const [k, v] of Object.entries(row)) {
      if (Buffer.isBuffer(v)) row[k] = v.length > 0 ? v[0] : 0;
    }
    return row;
  }
}
