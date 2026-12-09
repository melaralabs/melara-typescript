import { modelsList } from "../funcs/modelsList.js";
import { ClientSDK, RequestOptions } from "../lib/sdks.js";
import * as operations from "../models/operations/index.js";
import { PageIterator, unwrapResultIterator } from "../types/operations.js";

export class Models extends ClientSDK {
  async list(
    request?: operations.GetModelsRequest | undefined,
    options?: RequestOptions,
  ): Promise<PageIterator<operations.GetModelsResponse, { offset: number }>> {
    return unwrapResultIterator(modelsList(
      this,
      request,
      options,
    ));
  }

}
