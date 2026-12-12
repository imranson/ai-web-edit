import { type Doc } from "./documents";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("writer", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("documents", { keyPath: "id" });
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(Error("Close other Writer tabs and retry."));
    request.onsuccess = () => resolve(request.result);
  });
}

export async function readDocuments(): Promise<Doc[]> {
  const db = await openDatabase();
  try {
    return await new Promise<Doc[]>((resolve, reject) => {
      const transaction = db.transaction("documents", "readonly");
      const request = transaction.objectStore("documents").getAll();
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// Only change this tab's edited records; leave unrelated records in other tabs intact.
export async function writeDocuments(
  previous: Doc[],
  next: Doc[],
): Promise<void> {
  const db = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("documents", "readwrite");
      const store = transaction.objectStore("documents");
      for (const doc of previous)
        if (!next.some((d) => d.id === doc.id)) store.delete(doc.id);
      for (const doc of next)
        if (previous.find((d) => d.id === doc.id) !== doc) store.put(doc);
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}
