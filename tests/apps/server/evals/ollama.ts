export class Ollama {
  constructor(private readonly port: number) {}

  async prepare(model: string, context: number | undefined) {
    const name = context ? `${model.split(":")[0]}:homeward-eval` : model;
    if (context) await this.copy(model, name, context);

    await this.request("POST", "generate", {
      model: name,
      stream: false,
    });
    const { models } = await (await this.request("GET", "ps")).json();
    const loaded = models.find((entry: { name: string }) => entry.name === name);
    if (!loaded || (context && loaded.context_length !== context)) {
      if (context) await this.remove(name);
      throw new Error(
        `Ollama did not load ${name}. Use its full name, and unload other copies of this model.`,
      );
    }

    return {
      name,
      context: Number(loaded.context_length),
      port: this.port,
      close: async () => {
        if (context) await this.remove(name);
      },
    };
  }

  private async remove(model: string) {
    await this.request("DELETE", "delete", {
      model,
    });
  }

  private async copy(from: string, model: string, context: number) {
    const { models } = await (await this.request("GET", "tags")).json();
    if (models.some((entry: { name: string }) => entry.name === model)) {
      throw new Error(`${model} already exists in Ollama. Remove it, then try again.`);
    }

    await this.request("POST", "create", {
      model,
      from,
      parameters: {
        num_ctx: context,
      },
      stream: false,
    });
  }

  private async request(method: string, path: string, body?: object) {
    const response = await fetch(`http://127.0.0.1:${this.port}/api/${path}`, {
      method,
      ...(body && {
        body: JSON.stringify(body),
      }),
    });
    if (!response.ok) {
      throw new Error(`Ollama refused ${path}: ${response.status} ${await response.text()}`);
    }
    return response;
  }
}
