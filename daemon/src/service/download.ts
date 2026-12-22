import path from "path";
import fs from "fs-extra";
import axios, { type AxiosResponse } from "axios";
import { pipeline, Readable } from "stream";
import logger from "./log";
import { getCommonHeaders } from "../common/network";

export async function downloadFileToLocalFile(
  url: string,
  localFilePath: string
): Promise<boolean> {
  logger.info(`Download File: ${url} --> ${path.normalize(localFilePath)}`);
  let response: AxiosResponse<Readable>;
  try {
    if (fs.existsSync(localFilePath)) fs.removeSync(localFilePath);
    response = await axios<Readable>({
      url,
      responseType: "stream",
      timeout: 1000 * 20,
      headers: getCommonHeaders(url),
      maxRedirects: 10
    });
  } catch (error: any) {
    // Callers have always received the message, not the Error.
    throw error.message;
  }
  return new Promise((resolve, reject) => {
    try {
      const writeStream = fs.createWriteStream(path.normalize(localFilePath));
      pipeline(response.data, writeStream, (err) => {
        if (err) {
          fs.remove(localFilePath, () => {});
          reject(err);
        } else {
          fs.chmodSync(localFilePath, 0o777);
          resolve(true);
        }
      });
    } catch (error: any) {
      reject(error.message);
    }
  });
}
