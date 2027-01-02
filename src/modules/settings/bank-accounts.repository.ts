import { Injectable } from "@nestjs/common";
import { Knex } from "knex";
import { BaseRepository } from "../../core/base/base.repository";
import { DatabaseService } from "../../core/database/database.service";
import { Row } from "./settings-lookups.repository";

const BANKS = "Organisation.OrgBankAccountsTbl";

// Organisation_model bank-account queries.
@Injectable()
export class BankAccountsRepository extends BaseRepository {
  constructor(db: DatabaseService) {
    super(db);
  }

  // getBankAccountList — cash first, then the default, then oldest first
  async list(orgUID: number): Promise<Row[]> {
    return this.read(BANKS)
      .select(
        "BankAccountUID", "AccountName", "BankName", "AccountNumber",
        "IFSC", "BranchName", "UPIId", "UPINumber",
        "OpeningBalance", "Notes", "IsDefault", "IsCash",
        "CreatedOn", "UpdatedOn"
      )
      .where({ OrgUID: orgUID, IsDeleted: 0, IsActive: 1 })
      .orderBy([
        { column: "IsCash", order: "desc" },
        { column: "IsDefault", order: "desc" },
        { column: "BankAccountUID", order: "asc" },
      ]);
  }

  async find(orgUID: number, bankUID: number): Promise<Row | null> {
    const row = await this.read(BANKS).select("*").where({ BankAccountUID: bankUID, OrgUID: orgUID, IsDeleted: 0 }).first();
    return row ?? null;
  }

  /*
   * Opening + money in - money out + transfers in - transfers out.
   * Money is every live payment (parties, expenses, other income) by its direction. Cancelled payments and
   * credit adjustments (PaymentTypeUID 0) move no money. Cash payments are saved without an account, so
   * they belong to the cash account.
   */
  async balance(orgUID: number, bankUID: number): Promise<number> {
    const result = await this.read.raw(
      `SELECT BA.OpeningBalance,
              COALESCE((SELECT SUM(CASE WHEN COALESCE(P.PaymentDirection, IF(P.PartyType = 'S', 'Out', 'In')) = 'Out' THEN -P.Amount ELSE P.Amount END)
                          FROM Transaction.PaymentsTbl P
                          LEFT JOIN Global.PaymentTypesTbl PT ON PT.PaymentTypeUID = P.PaymentTypeUID
                         WHERE P.OrgUID = BA.OrgUID AND P.IsDeleted = 0 AND P.IsActive = 1 AND P.IsCancelled = 0
                           AND COALESCE(P.PaymentTypeUID, -1) <> 0
                           AND (P.BankAccountUID = BA.BankAccountUID OR (BA.IsCash = 1 AND P.BankAccountUID IS NULL AND PT.IsCash = 1))), 0) AS NetPayments,
              COALESCE((SELECT SUM(FT.Amount) FROM Transaction.FundTransfersTbl FT WHERE FT.ToBankUID = BA.BankAccountUID AND FT.IsDeleted = 0), 0) AS TransferIn,
              COALESCE((SELECT SUM(FT.Amount) FROM Transaction.FundTransfersTbl FT WHERE FT.FromBankUID = BA.BankAccountUID AND FT.IsDeleted = 0), 0) AS TransferOut
         FROM Organisation.OrgBankAccountsTbl BA
        WHERE BA.BankAccountUID = ? AND BA.OrgUID = ? AND BA.IsDeleted = 0`,
      [bankUID, orgUID]
    );
    const row = result[0][0];
    if (!row) return 0;
    return Number(row.OpeningBalance) + Number(row.NetPayments) + Number(row.TransferIn) - Number(row.TransferOut);
  }

  async insert(data: Row, trx: Knex.Transaction): Promise<number> {
    const [id] = await trx(BANKS).insert(data);
    return Number(id);
  }

  async update(orgUID: number, where: Row, data: Row, trx?: Knex.Transaction): Promise<number> {
    return this.writer(trx)(BANKS).where({ ...where, OrgUID: orgUID }).update(data);
  }

  // One default bank per organisation
  async clearDefault(orgUID: number, userUID: number, trx: Knex.Transaction): Promise<void> {
    await trx(BANKS).where({ OrgUID: orgUID, IsDeleted: 0 }).update({ IsDefault: 0, UpdatedBy: userUID });
  }

  async insertTransfer(data: Row, trx: Knex.Transaction): Promise<number> {
    const [id] = await trx("Transaction.FundTransfersTbl").insert(data);
    return Number(id);
  }
}
