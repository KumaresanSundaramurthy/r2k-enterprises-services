import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Injectable, Logger } from "@nestjs/common";
import { randomUUID } from "crypto";
import { FileRequestDto, AttachmentRefDto } from "./dto";
import { FILE_TYPES, MAX_FILE_BYTES } from "./support.constants";
import { fail } from "./support.util";

export interface VerifiedFile {
  FilePath: string;
  FileName: string;
  FileType: string;
  FileSize: number;
}

/* Attachments go straight from the client to the bucket; the server only signs links and checks the result. */
@Injectable()
export class SupportStorageService {
  private readonly logger = new Logger(SupportStorageService.name);
  private client: S3Client | null = null;

  async presign(prefix: string, files: FileRequestDto[]): Promise<Array<Record<string, unknown>>> {
    const month = new Date().toISOString().slice(0, 7);
    return Promise.all(
      files.map(async (file) => {
        const extension = FILE_TYPES[file.fileType];
        if (!extension) fail(`${file.fileName}: this file type is not allowed.`);
        if (file.fileSize > MAX_FILE_BYTES) fail(`${file.fileName}: files must be 5 MB or smaller.`);
        const objectKey = `${prefix}${month}/${randomUUID()}.${extension}`;
        const uploadUrl = await getSignedUrl(
          this.s3(),
          new PutObjectCommand({ Bucket: this.bucket(), Key: objectKey, ContentType: file.fileType }),
          { expiresIn: 600, signableHeaders: new Set(["content-type"]) }
        );
        return { fileName: file.fileName, fileType: file.fileType, fileSize: file.fileSize, objectKey, uploadUrl };
      })
    );
  }

  /** Stores a file sent to this server, as every other upload in the app does (no browser-to-bucket CORS needed). */
  async store(prefix: string, file: Express.Multer.File): Promise<Record<string, unknown>> {
    const fileName = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 255);
    const extension = FILE_TYPES[file.mimetype];
    if (!extension) fail(`${fileName}: this file type is not allowed.`);
    const objectKey = `${prefix}${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${extension}`;
    await this.s3().send(new PutObjectCommand({ Bucket: this.bucket(), Key: objectKey, Body: file.buffer, ContentType: file.mimetype }));
    return { objectKey, fileName, fileType: file.mimetype };
  }

  /** Accepts only keys this caller was issued, and reads the real type and size from the bucket. */
  async verify(prefix: string, refs: AttachmentRefDto[] = []): Promise<VerifiedFile[]> {
    const unique = [...new Map(refs.map((ref) => [ref.objectKey, ref])).values()];
    const pattern = /^\d{4}-\d{2}\/[0-9a-f-]{36}\.[a-z0-9]+$/;
    return Promise.all(
      unique.map(async (ref) => {
        if (!ref.objectKey.startsWith(prefix) || !pattern.test(ref.objectKey.slice(prefix.length))) fail("Invalid attachment.");
        const head = await this.s3()
          .send(new HeadObjectCommand({ Bucket: this.bucket(), Key: ref.objectKey }))
          .catch(() => fail(`${ref.fileName}: upload not found. Please attach it again.`));
        const size = Number(head.ContentLength ?? 0);
        const type = String(head.ContentType ?? "");
        if (size <= 0 || size > MAX_FILE_BYTES) fail(`${ref.fileName}: files must be 5 MB or smaller.`);
        if (!FILE_TYPES[type]) fail(`${ref.fileName}: this file type is not allowed.`);
        return { FilePath: ref.objectKey, FileName: ref.fileName, FileType: type, FileSize: size };
      })
    );
  }

  downloadUrl(key: string, fileName: string, fileType: string): Promise<string> {
    const disposition = fileType.startsWith("image/") || fileType === "application/pdf" ? "inline" : "attachment";
    const safeName = fileName.replace(/[^\w.\- ]/g, "_");
    return getSignedUrl(
      this.s3(),
      new GetObjectCommand({ Bucket: this.bucket(), Key: key, ResponseContentDisposition: `${disposition}; filename="${safeName}"` }),
      { expiresIn: 3600 }
    );
  }

  async remove(key: string): Promise<boolean> {
    try {
      await this.s3().send(new DeleteObjectCommand({ Bucket: this.bucket(), Key: key }));
      return true;
    } catch (err) {
      this.logger.error(`Delete of ${key} failed: ${(err as Error).message}`);
      return false;
    }
  }

  private bucket(): string {
    const bucket = process.env.SUPPORT_R2_BUCKET_NAME || process.env.AWS_BUCKET_NAME;
    if (!bucket) fail("File storage is not configured.", 503);
    return bucket;
  }

  private s3(): S3Client {
    if (this.client) return this.client;
    this.client =
      process.env.FILE_UPLOAD === "amazonaws"
        ? new S3Client({
            region: "ap-south-1",
            credentials: { accessKeyId: process.env.AWS_KEY || "", secretAccessKey: process.env.AWS_SECRET || "" },
            requestChecksumCalculation: "WHEN_REQUIRED",
          })
        : new S3Client({
            region: "auto",
            endpoint: process.env.CFLARE_ENDPOINT,
            credentials: { accessKeyId: process.env.CFLARE_ACC_KEY || "", secretAccessKey: process.env.CFLARE_SECRET || "" },
            requestChecksumCalculation: "WHEN_REQUIRED",
            responseChecksumValidation: "WHEN_REQUIRED",
          });
    return this.client;
  }
}
