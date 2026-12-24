import { Injectable } from "@nestjs/common";

/** Name + description normalisation for product masters. */
@Injectable()
export class ProductTextService {
  async normalize(name: string | null | undefined, description: string | null | undefined) {
    return {
      name: (name ?? "").trim() || null,
      description: (description ?? "").trim() || null,
    };
  }
}
