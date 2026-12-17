import type { z } from "zod";
import type { designChecks } from "./quality.js";
import type { Checks } from "./session.js";

type Evidence = { checks?: Checks; design?: z.infer<typeof designChecks>; receipts: string[]; revision: number };
export const viewports = [1440,768,390,320];

// Keep requirements and write evidence per page. Never carry visual passes across calls.
export class EvidenceBook {
  private pages = new Map<string,Evidence>();
  page(path:string) {
    const key = path.replace(/\.html$/,"");
    let record = this.pages.get(key);
    if (!record) {
      if (this.pages.size>=32) this.pages.delete(this.pages.keys().next().value!);
      record={receipts:[],revision:0};
      this.pages.set(key,record);
    }
    return record;
  }
  saved(path:string,receipt?:{task:string;id:string}) {
    const entry=this.page(path);
    entry.revision++;
    if (receipt?.id && !entry.receipts.includes(receipt.id)) {
      entry.receipts.push(receipt.id);
    }
    return this.summary(path);
  }
  summary(path:string) {
    const entry=this.page(path);
    return {scope:"this page in this server session",verifiedSaves:entry.receipts.length,receiptIds:[...entry.receipts]};
  }
  coverage(path:string,requested?:number[],design?:Evidence["design"]) {
    const entry=this.page(path);
    const targets=design ?? entry.design;
    const widths = new Set(requested ?? viewports);
    if (entry.revision || targets) for (const w of viewports) widths.add(w);
    for (const c of targets ?? []) widths.add(c.width);
    if (widths.size>10) throw Error("Review up to ten distinct widths including the four defaults.");
    return {widths:[...widths],design:targets,revision:entry.revision};
  }
}
