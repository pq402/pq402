/** Answers whose body can't be cancelled cleanly: `cancel()` never settles, or it rejects. */
export const stuckBodies: Array<[string, (init: ResponseInit) => Response]> = [
  ["never settles", (init) => new Response(new ReadableStream({ cancel: () => new Promise<void>(() => undefined) }), init)],
  ["rejects", (init) => new Response(new ReadableStream({ cancel: () => Promise.reject(new Error("cancel failed")) }), init)],
  [
    "rejects because something else reads the body",
    (init) => {
      const response = new Response(new ReadableStream(), init);
      response.body!.getReader();
      return response;
    },
  ],
];
