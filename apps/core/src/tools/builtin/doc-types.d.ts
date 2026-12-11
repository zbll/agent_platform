/**
 * read-excel-file v9 未捆绑类型声明（纯运行时 ESM 包），
 * 这里声明 doc_read 工具实际用到的最小类型，缺省其余部分。
 */
declare module "read-excel-file" {
  /** 无 schema 解析时，按行列返回原始值数组（数字/字符串/Date/空）。 */
  const readXlsxFile: (data: Buffer | Uint8Array | ArrayBuffer) => Promise<unknown[][]>;
  export default readXlsxFile;
}