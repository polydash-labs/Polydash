import { useEffect, useState } from "react";
import { AppState, Linking, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as SecureStore from "expo-secure-store";
import * as ImagePicker from "expo-image-picker";
import { File, Paths } from "expo-file-system";
import { RecordingPresets, requestRecordingPermissionsAsync, setAudioModeAsync, useAudioRecorder } from "expo-audio";
import Markdown from "react-native-markdown-display";
import {
  SYNC_COLLECTIONS,
  base64ToBytes,
  bytesToBase64,
  decryptJson,
  deriveSyncKey,
  encryptJson,
  randomBytes,
  type SyncRecord,
  type XaiCitation,
} from "polyagent-sync";
import { fetchHostedBalanceResult, formatCreditBalance, hostedPayUrl, isInsufficientBalanceError, revokeHostedSession, streamHostedReply, streamXaiReply } from "./src/chat";
import { emptyLibrary, live, mergeLibrary, type Library } from "./src/library";

const SESSION = "polyagent.session";
const SYNC_KEY = "polyagent.syncKey";
const XAI_ACCOUNT = "polyagent.apiKey";
const SALT = "polyagent.syncSalt";
const DRAFT = "polyagent.draft";

interface ConversationBody {
  id: string;
  title: string;
  projectId: string | null;
  createdAt: number;
  updatedAt: number;
}

interface MessageBody {
  id: string;
  conversationId: string;
  role: "user" | "assistant";
  content: string;
  createdAt: number;
  citations?: Array<{ url: string; title: string }>;
}

/** A send that failed after the user message was saved — retry re-sends it. */
interface FailedSend {
  text: string;
  images: string[];
  conversationId: string;
  userRecordId: string;
}

function newId(): string {
  return bytesToBase64(randomBytes(12)).replace(/[^A-Za-z0-9]/g, "x").slice(0, 16);
}

function libraryFile(): File {
  return new File(Paths.document, "polyagent-library.json");
}

async function readLibrary(): Promise<Library> {
  const file = libraryFile();
  if (!file.exists) return emptyLibrary();
  return { ...emptyLibrary(), ...(JSON.parse(await file.text()) as Library) };
}

async function writeLibrary(library: Library): Promise<void> {
  const file = libraryFile();
  if (!file.exists) file.create();
  await file.write(JSON.stringify(library));
}

const markdownStyles = StyleSheet.create({
  body: { color: "#f3f7ee", fontSize: 15, lineHeight: 21 },
  heading1: { color: "#f3f7ee" },
  heading2: { color: "#f3f7ee" },
  heading3: { color: "#f3f7ee" },
  paragraph: { color: "#f3f7ee" },
  link: { color: "#9dffb8" },
  blockquote: { color: "#b7c3ae", borderLeftColor: "#2c3828" },
  code_inline: { color: "#9dffb8", backgroundColor: "#1a2416" },
  code_block: { color: "#e8f5e0", backgroundColor: "#16210f" },
  fence: { color: "#e8f5e0", backgroundColor: "#16210f" },
});

export default function App() {
  const recorder = useAudioRecorder(RecordingPresets.HIGH_QUALITY);
  const [baseUrl, setBaseUrl] = useState("https://polyagent.cloud");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [session, setSession] = useState<string | null>(null);
  const [syncKey, setSyncKey] = useState<string | null>(null);
  const [library, setLibrary] = useState<Library>(emptyLibrary());
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  const [note, setNote] = useState("Local until you sign in.");
  const [busy, setBusy] = useState(false);
  const [creditBalanceCents, setCreditBalanceCents] = useState<number | null>(null);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  // The assistant reply streaming in right now; null when no send is running.
  const [streamingText, setStreamingText] = useState<string | null>(null);
  // A send that failed after its user message was saved — retry it.
  const [failedSend, setFailedSend] = useState<FailedSend | null>(null);

  // Hosted chat: no BYO key in the secure store, signed in. Chat is
  // paid with Poly credits; web/X search and voice stay off the hosted
  // path on the phone — search bills are not in the usage the server
  // meters, and Talk is still wired to BYO xAI only (see toggleMic).
  // Image attachments are chat tokens and stay allowed.
  const hostedMode = !apiKey.trim() && session != null;

  // Poll the hosted balance when the person comes back to the app —
  // e.g. after topping up in the browser. A failure shows an error
  // with a retry instead of a silent "…" forever.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" || !session) return;
      void refreshBalance();
    });
    return () => subscription.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session, baseUrl]);

  async function refreshBalance() {
    if (!session) return;
    const result = await fetchHostedBalanceResult(baseUrl, session);
    if (result.ok) {
      setCreditBalanceCents(result.balanceCents);
      setBalanceError(null);
    } else {
      setBalanceError(result.error);
    }
  }

  async function openTopUp() {
    await Linking.openURL(hostedPayUrl(baseUrl, session ?? undefined));
  }

  useEffect(() => {
    void (async () => {
      const [savedSession, savedKey, savedApi, savedSalt, savedDraft] = await Promise.all([
        SecureStore.getItemAsync(SESSION),
        SecureStore.getItemAsync(SYNC_KEY),
        SecureStore.getItemAsync(XAI_ACCOUNT),
        SecureStore.getItemAsync(SALT),
        SecureStore.getItemAsync(DRAFT),
      ]);
      setSession(savedSession);
      setSyncKey(savedKey);
      if (savedApi) setApiKey(savedApi);
      if (savedDraft) setDraft(savedDraft);
      setDraftLoaded(true);
      if (savedSalt) setNote(savedSession ? "Signed in. Sync when you are ready." : "Local until you sign in.");
      setLibrary(await readLibrary());
    })();
  }, []);

  // Persist the composer draft so killing the app does not lose it.
  // Debounced, and only after the saved draft has loaded, so the
  // initial empty draft never overwrites a restored one.
  useEffect(() => {
    if (!draftLoaded) return;
    const id = setTimeout(() => {
      void SecureStore.setItemAsync(DRAFT, draft).catch(() => undefined);
    }, 400);
    return () => clearTimeout(id);
  }, [draft, draftLoaded]);

  async function remember(next: Library) {
    setLibrary(next);
    await writeLibrary(next);
  }

  async function sendCode() {
    setBusy(true);
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/account/magic-link`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const body = await response.json() as { error?: string; devCode?: string };
      if (!response.ok) throw new Error(body.error || "Could not send the code.");
      setNote(body.devCode ? `Development code: ${body.devCode}` : "Check your email for the code.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not send the code.");
    } finally {
      setBusy(false);
    }
  }

  async function signIn() {
    setBusy(true);
    try {
      const response = await fetch(`${baseUrl.replace(/\/$/, "")}/api/account/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code }),
      });
      const body = await response.json() as { error?: string; sessionToken?: string; syncSalt?: string };
      if (!response.ok || !body.sessionToken || !body.syncSalt) throw new Error(body.error || "Could not sign in.");
      await SecureStore.setItemAsync(SESSION, body.sessionToken);
      await SecureStore.setItemAsync(SALT, body.syncSalt);
      setSession(body.sessionToken);
      setNote("Signed in. Set the same sync passphrase you use on the desktop.");
      const result = await fetchHostedBalanceResult(baseUrl, body.sessionToken);
      if (result.ok) {
        setCreditBalanceCents(result.balanceCents);
        setBalanceError(null);
      } else {
        setBalanceError(result.error);
      }
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    const token = session;
    setBusy(true);
    try {
      // Revoke server-side first (DELETE /api/account/session), then
      // clear the local token and sync key whatever the server said.
      // The sync salt stays — it is overwritten on the next sign-in
      // and cannot derive the key without the passphrase.
      if (token) await revokeHostedSession(baseUrl, token);
    } finally {
      await SecureStore.deleteItemAsync(SESSION).catch(() => undefined);
      await SecureStore.deleteItemAsync(SYNC_KEY).catch(() => undefined);
      setSession(null);
      setSyncKey(null);
      setCreditBalanceCents(null);
      setBalanceError(null);
      setNote("Signed out. Your chats stay on this phone; sign in again to sync.");
      setBusy(false);
    }
  }

  async function savePassphrase() {
    const salt = await SecureStore.getItemAsync(SALT);
    if (!salt) {
      setNote("Sign in first.");
      return;
    }
    try {
      const key = deriveSyncKey(passphrase, base64ToBytes(salt));
      const encoded = bytesToBase64(key);
      await SecureStore.setItemAsync(SYNC_KEY, encoded);
      setSyncKey(encoded);
      setPassphrase("");
      setNote("Sync key saved on this phone. It is not uploaded.");
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Could not save the passphrase.");
    }
  }

  async function sync() {
    if (!session || !syncKey) {
      setNote("Sign in and set a sync passphrase first.");
      return;
    }
    setBusy(true);
    try {
      const key = base64ToBytes(syncKey);
      const root = baseUrl.replace(/\/$/, "");
      const headers = { authorization: `Bearer ${session}`, "content-type": "application/json" };
      const outgoing = [];
      for (const collection of SYNC_COLLECTIONS) {
        const records = library[collection as keyof Library];
        for (const record of records) {
          const sealed = encryptJson(key, record.deleted ? { deleted: true } : record.body);
          outgoing.push({ collection, id: record.id, nonce: sealed.nonce, ciphertext: sealed.ciphertext, updatedAt: record.updatedAt });
        }
      }
      for (let index = 0; index < outgoing.length; index += 100) {
        const response = await fetch(`${root}/api/sync/push`, {
          method: "POST",
          headers,
          body: JSON.stringify({ blobs: outgoing.slice(index, index + 100) }),
        });
        if (!response.ok) throw new Error(`Sync push failed (${response.status}).`);
      }
      const pulled = await fetch(`${root}/api/sync/pull?since=0`, { headers });
      if (!pulled.ok) throw new Error(`Sync pull failed (${pulled.status}).`);
      const payload = await pulled.json() as { blobs?: Array<{ collection: string; id: string; nonce: string; ciphertext: string; updatedAt: number }> };
      const incoming = emptyLibrary();
      for (const blob of payload.blobs ?? []) {
        if (blob.collection === "secrets" || !(blob.collection in incoming)) continue;
        const decoded = decryptJson(key, blob.nonce, blob.ciphertext) as { deleted?: boolean };
        const record: SyncRecord = decoded?.deleted
          ? { id: blob.id, updatedAt: blob.updatedAt, deleted: true }
          : { id: blob.id, updatedAt: blob.updatedAt, body: decoded };
        incoming[blob.collection as keyof Library].push(record);
      }
      const merged = mergeLibrary(library, incoming);
      await remember(merged);
      setNote(`Synced ${outgoing.length} up and ${(payload.blobs ?? []).length} down.`);
    } catch (err) {
      setNote(err instanceof Error ? err.message : "Sync failed.");
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    const text = draft.trim();
    if ((!text && images.length === 0) || busy) return;
    const conversationId = activeId ?? newId();
    const attached = images;
    setDraft("");
    setImages([]);
    await attemptSend({ text, images: attached, conversationId });
  }

  async function retrySend() {
    if (!failedSend || busy) return;
    const retry = failedSend;
    setFailedSend(null);
    await attemptSend(retry);
  }

  async function attemptSend(input: { text: string; images: string[]; conversationId: string; userRecordId?: string }): Promise<void> {
    // BYO key wins: direct xAI, no balance checks, no proxy. Without a
    // key, a signed-in session chats hosted on Poly credits.
    const byoKey = apiKey.trim();
    if (!byoKey && !session) {
      setNote("Sign in to chat with Poly credits, or add an xAI API key. The key stays in this phone's secure store.");
      return;
    }
    setBusy(true);
    setFailedSend(null);
    const now = Date.now();
    const conversationId = input.conversationId;
    const userId = input.userRecordId ?? newId();
    let next = library;
    if (!input.userRecordId) {
      // First attempt: save the user message, then send. A retry
      // reuses the saved message instead of duplicating it.
      const userRecord: SyncRecord = {
        id: userId,
        updatedAt: now,
        body: { id: userId, conversationId, role: "user", content: input.text, createdAt: now } satisfies MessageBody,
      };
      const title = input.text.slice(0, 48) || "Image";
      const conversationRecord: SyncRecord = library.conversations.find((record) => record.id === conversationId) ?? {
        id: conversationId,
        updatedAt: now,
        body: { id: conversationId, title, projectId: null, createdAt: now, updatedAt: now } satisfies ConversationBody,
      };
      next = mergeLibrary(library, { conversations: [{ ...conversationRecord, updatedAt: now }], messages: [userRecord] });
      await remember(next);
      setActiveId(conversationId);
    }
    const history = live<MessageBody>(next.messages.filter((record) => {
      const body = record.body as MessageBody | undefined;
      return body?.conversationId === conversationId && body?.id !== userId;
    })).map((message) => ({ role: message.role, content: message.content }));
    setStreamingText("");
    try {
      // Deltas stream into the assistant bubble as they arrive; the
      // status line keeps a 180-char slice as a progress indicator only.
      const onDelta = (partial: string) => {
        setStreamingText(partial);
        setNote(partial.slice(0, 180));
      };
      const reply: { text: string; citations: XaiCitation[]; balanceCents?: number } = byoKey
        ? await streamXaiReply({
            apiKey: byoKey,
            text: input.text,
            history,
            images: input.images,
            onDelta,
          })
        : await streamHostedReply({
            sessionToken: session!,
            baseUrl,
            text: input.text,
            history,
            images: input.images,
            onDelta,
          });
      const assistantId = newId();
      const doneAt = Date.now();
      const assistant: SyncRecord = {
        id: assistantId,
        updatedAt: doneAt,
        body: {
          id: assistantId,
          conversationId,
          role: "assistant",
          content: reply.text,
          createdAt: doneAt,
          citations: reply.citations,
        } satisfies MessageBody,
      };
      next = mergeLibrary(next, { messages: [assistant] });
      await remember(next);
      setStreamingText(null);
      setNote(reply.citations[0]?.title || "Reply saved on this phone.");
      if (!byoKey) {
        // The stream's done event carries the new balance; fall back
        // to a poll when the server did not send one.
        if (reply.balanceCents != null) {
          setCreditBalanceCents(reply.balanceCents);
          setBalanceError(null);
        } else {
          void refreshBalance();
        }
      }
    } catch (err) {
      setStreamingText(null);
      if (isInsufficientBalanceError(err)) {
        // Keep the draft, stay signed in, do not call xAI. The pay
        // page opens with the session, so no second sign-in; the
        // person sends the same draft again after topping up. The
        // message stays in the conversation as well.
        setDraft(input.text);
        setImages(input.images);
        setNote("Your Poly credits balance is too low to reserve this reply. The pay page opened — top up, then send the same message again.");
        if (session) void Linking.openURL(hostedPayUrl(baseUrl, session)).catch(() => undefined);
        void refreshBalance();
      } else {
        // The user message is already saved in the conversation; keep
        // it and offer a retry instead of leaving it orphaned.
        setFailedSend({ text: input.text, images: input.images, conversationId, userRecordId: userId });
        setNote(err instanceof Error ? err.message : "The reply failed.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function pickImage() {
    const result = await ImagePicker.launchImageLibraryAsync({ base64: true, mediaTypes: ["images"], quality: 0.6 });
    const encoded = result.canceled ? null : result.assets[0]?.base64;
    if (encoded) setImages((current) => [...current, `data:image/jpeg;base64,${encoded}`].slice(0, 4));
  }

  async function toggleMic() {
    if (recorder.isRecording) {
      await recorder.stop();
      const uri = recorder.uri;
      if (!uri || !apiKey.trim()) {
        setNote(apiKey.trim() ? "No recording." : "Add an xAI API key before transcription.");
        return;
      }
      const form = new FormData();
      form.append("model", "grok-voice-transcribe-2.0");
      form.append("language", "en");
      form.append("format", "true");
      form.append("file", { uri, name: "speech.m4a", type: "audio/mp4" } as never);
      const response = await fetch("https://api.x.ai/v1/stt", {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey.trim()}` },
        body: form,
      });
      const body = await response.json().catch(() => ({})) as { text?: string };
      if (!response.ok || !body.text) {
        setNote(`Transcription failed (${response.status}).`);
        return;
      }
      setDraft(body.text);
      setNote("Transcript ready. Send when you want.");
      return;
    }
    const permission = await requestRecordingPermissionsAsync();
    if (!permission.granted) {
      setNote("Microphone permission is off.");
      return;
    }
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
    await recorder.prepareToRecordAsync();
    recorder.record();
    setNote("Listening. Tap Stop, then the transcript lands in the composer.");
  }

  const conversations = live<ConversationBody>(library.conversations).sort((a, b) => b.updatedAt - a.updatedAt);
  const messages = live<MessageBody>(library.messages.filter((record) => (record.body as MessageBody | undefined)?.conversationId === activeId));

  return (
    <View style={styles.app}>
      <StatusBar style="light" />
      <Text style={styles.title}>Polyagent</Text>
      <Text style={styles.note}>{note}</Text>
      {!session ? (
        <View style={styles.card}>
          <TextInput style={styles.input} value={baseUrl} autoCapitalize="none" onChangeText={setBaseUrl} />
          <TextInput style={styles.input} value={email} autoCapitalize="none" placeholder="Email" placeholderTextColor="#8b9384" onChangeText={setEmail} />
          <Pressable style={styles.button} disabled={busy} onPress={() => void sendCode()}><Text style={styles.buttonText}>Email a code</Text></Pressable>
          <TextInput style={styles.input} value={code} autoCapitalize="characters" placeholder="Code" placeholderTextColor="#8b9384" onChangeText={setCode} />
          <Pressable style={styles.button} disabled={busy} onPress={() => void signIn()}><Text style={styles.buttonText}>Sign in</Text></Pressable>
        </View>
      ) : (
        <View style={styles.card}>
          <TextInput style={styles.input} value={passphrase} secureTextEntry placeholder="Sync passphrase" placeholderTextColor="#8b9384" onChangeText={setPassphrase} />
          <View style={styles.row}>
            <Pressable style={styles.button} onPress={() => void savePassphrase()}><Text style={styles.buttonText}>Save phrase</Text></Pressable>
            <Pressable style={styles.button} disabled={busy || !syncKey} onPress={() => void sync()}><Text style={styles.buttonText}>Sync</Text></Pressable>
            <Pressable style={styles.button} disabled={busy} onPress={() => void signOut()}><Text style={styles.buttonText}>Sign out</Text></Pressable>
          </View>
        </View>
      )}
      <TextInput style={styles.input} value={apiKey} secureTextEntry placeholder="xAI API key, stored on this phone" placeholderTextColor="#8b9384" onChangeText={(value) => { setApiKey(value); void SecureStore.setItemAsync(XAI_ACCOUNT, value); }} />
      <ScrollView style={styles.list}>
        {conversations.map((conversation) => (
          <Pressable key={conversation.id} onPress={() => setActiveId(conversation.id)}>
            <Text style={conversation.id === activeId ? styles.active : styles.item}>{conversation.title}</Text>
          </Pressable>
        ))}
        {messages.map((message) => (
          <View key={message.id} style={styles.message}>
            <Text style={styles.role}>{message.role === "user" ? "You" : "Polyagent"}</Text>
            <Markdown style={markdownStyles}>{message.content}</Markdown>
            {message.citations?.[0] ? <Text style={styles.citation}>{message.citations[0].url}</Text> : null}
          </View>
        ))}
        {streamingText != null && (
          <View style={styles.message}>
            <Text style={styles.role}>Polyagent</Text>
            <Markdown style={markdownStyles}>{streamingText}</Markdown>
          </View>
        )}
      </ScrollView>
      {images.length > 0 && <Text style={styles.note}>{images.length} image attached</Text>}
      {hostedMode && (
        <View style={styles.row}>
          <Text style={styles.note}>Poly credits: {creditBalanceCents == null ? "…" : formatCreditBalance(creditBalanceCents)}</Text>
          <Pressable style={styles.button} onPress={() => void openTopUp()}><Text style={styles.buttonText}>Top up</Text></Pressable>
          {balanceError ? (
            <Pressable style={styles.button} onPress={() => void refreshBalance()}><Text style={styles.buttonText}>Retry balance</Text></Pressable>
          ) : null}
        </View>
      )}
      {balanceError ? <Text style={styles.error}>{balanceError}</Text> : null}
      {failedSend ? (
        <View style={styles.row}>
          <Text style={styles.error}>That send failed — your message is saved above.</Text>
          <Pressable style={styles.button} disabled={busy} onPress={() => void retrySend()}><Text style={styles.buttonText}>Retry send</Text></Pressable>
        </View>
      ) : null}
      <TextInput style={styles.draft} value={draft} multiline placeholder="Message" placeholderTextColor="#8b9384" onChangeText={setDraft} />
      <View style={styles.row}>
        <Pressable style={styles.button} onPress={() => void pickImage()}><Text style={styles.buttonText}>Image</Text></Pressable>
        <Pressable style={styles.button} onPress={() => void toggleMic()}><Text style={styles.buttonText}>{recorder.isRecording ? "Stop" : "Talk"}</Text></Pressable>
        <Pressable style={styles.button} disabled={busy} onPress={() => { setActiveId(null); }}><Text style={styles.buttonText}>New</Text></Pressable>
        <Pressable style={styles.button} disabled={busy} onPress={() => void send()}><Text style={styles.buttonText}>Send</Text></Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  app: { flex: 1, backgroundColor: "#10140f", padding: 16, paddingTop: 54, gap: 8 },
  title: { color: "#f3f7ee", fontSize: 22, fontWeight: "600" },
  note: { color: "#b7c3ae", fontSize: 13 },
  error: { color: "#ffb4a2", fontSize: 13 },
  card: { gap: 8 },
  input: { color: "#f3f7ee", borderColor: "#2c3828", borderWidth: 1, borderRadius: 10, padding: 10 },
  draft: { color: "#f3f7ee", borderColor: "#2c3828", borderWidth: 1, borderRadius: 10, padding: 10, minHeight: 64 },
  button: { backgroundColor: "#1c3d24", borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  buttonText: { color: "#d9ffe4" },
  row: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  list: { flex: 1 },
  item: { color: "#d5decc", paddingVertical: 6 },
  active: { color: "#9dffb8", paddingVertical: 6 },
  message: { paddingVertical: 8 },
  role: { color: "#9dffb8", fontSize: 13, fontWeight: "600", paddingBottom: 2 },
  citation: { color: "#8b9384", fontSize: 12, paddingTop: 4 },
});
