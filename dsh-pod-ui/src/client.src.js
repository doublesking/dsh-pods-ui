// Pod —— 唯一入口 UI，dsh Web 客户端插件（浏览器半侧）。左上角 Pod 字形 + 吉祥物栖位 + Worker 气泡。
// 构建：node tools/build.mjs 把 ASSETS 占位换成内嵌图片，输出 lib/client.js（dsh ModuleLoader 格式）。
window.__ModuleLoader__.load({
	id: "dsh-pod-ui",
	factory: (require) => {
		var module = { exports: {} };
		const React = require("react");
		const ReactDOM = require("react-dom");
		let ReactDOMClient = null;
		try { ReactDOMClient = require("react-dom/client"); } catch {}
		const h = React.createElement;
		const { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } = React;

		const ASSETS = /*__ASSETS__*/;
/*__THEME_POUR__*/
		const themePour = createThemePour();
/*__ATTACHMENT_KEEPER__*/
/*__ACCOUNT_MENU__*/
/*__MARKDOWN_LITE__*/
/*__ONBOARDING__*/
/*__MASCOT__*/
/*__WORKBENCH_HELPERS__*/
		// 浅色皮肤（glow / classic）存在本机，挂在 <html data-cc-skin> 上；只有经典白需要这个属性
		const SKIN_KEY = "cc-skin";
		const skinStore = (() => {
			const listeners = new Set();
			let value = "glow";
			try {
				value = normalizeSkin(localStorage.getItem(SKIN_KEY));
			} catch {}
			const paint = () => {
				if (value === "classic") document.documentElement.setAttribute("data-cc-skin", "classic");
				else document.documentElement.removeAttribute("data-cc-skin");
			};
			return {
				get: () => value,
				set: (next) => {
					value = normalizeSkin(next);
					try {
						localStorage.setItem(SKIN_KEY, value);
					} catch {}
					paint();
					for (const listener of listeners) listener();
				},
				subscribe: (listener) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				paint
			};
		})();
		// 设置 →「个人资料」里填的显示名，存在本机；左下角的头像和名字跟着它更新
		const PROFILE_KEY = "cc-profile-name";
		const profileStore = (() => {
			const listeners = new Set();
			let value = "";
			try {
				value = normalizeDisplayName(localStorage.getItem(PROFILE_KEY) ?? "");
			} catch {}
			const emit = () => {
				for (const listener of listeners) listener();
			};
			addEventListener("storage", (event) => {
				if (event.key !== PROFILE_KEY) return;
				value = normalizeDisplayName(event.newValue ?? "");
				emit();
			});
			return {
				get: () => value,
				set: (next) => {
					value = normalizeDisplayName(next);
					try {
						if (value === "") localStorage.removeItem(PROFILE_KEY);
						else localStorage.setItem(PROFILE_KEY, value);
					} catch {}
					emit();
				},
				subscribe: (listener) => {
					listeners.add(listener);
					return () => listeners.delete(listener);
				}
			};
		})();
		// 急停控制状态 + 待填密文申请单 + 跨组件打开控制台某页签（轻量订阅，随宿主路由同步）
		const podLiveStore = (() => {
			const listeners = new Set();
			let state = { control: null, secretRequests: [], loaded: false };
			let openConsoleFn = null;
			let inflight = null;
			const emit = () => {
				for (const listener of listeners) listener();
			};
			const refresh = () => {
				if (inflight) return inflight;
				inflight = Promise.all([
					fetch(POD_CONTROL_STATE_ROUTE, { credentials: "same-origin", headers: { Accept: "application/json" } }).then((r) => r.ok ? r.json() : null).catch(() => null),
					fetch(POD_SECRETS_LIST_ROUTE, { credentials: "same-origin", headers: { Accept: "application/json" } }).then((r) => r.ok ? r.json() : null).catch(() => null)
				]).then(([ctrl, sec]) => {
					state = {
						control: ctrl?.state ?? state.control,
						secretRequests: Array.isArray(sec?.requests) ? sec.requests : state.secretRequests,
						loaded: true
					};
					emit();
				}).finally(() => {
					inflight = null;
				});
				return inflight;
			};
			return {
				get: () => state,
				subscribe: (listener) => {
					listeners.add(listener);
					if (!state.loaded && !inflight) refresh();
					return () => listeners.delete(listener);
				},
				refresh,
				setControl: (control) => {
					state = { ...state, control, loaded: true };
					emit();
				},
				setSecretRequests: (secretRequests) => {
					state = { ...state, secretRequests: Array.isArray(secretRequests) ? secretRequests : [], loaded: true };
					emit();
				},
				registerConsoleOpener: (fn) => {
					openConsoleFn = fn;
					return () => { if (openConsoleFn === fn) openConsoleFn = null; };
				},
				openConsole: (tab = "memory") => {
					openConsoleFn?.(tab);
				}
			};
		})();
		// 主会话 id：BrandMark 一直挂着，记下来给左下角菜单读账本和记忆用
		let knownRouterId = null;
		// 输入框附件暂存：dsh 切换会话时会丢掉未发送的附件（草稿只存文字），Pod 记住用户加进来的文件，切回会话时重新加回
		const attachmentKeeper = createAttachmentKeeper();
		const SESSION_ATTR = "data-conversation-session";
		let restoringAttachments = false;
		function sessionOfNode(node) {
			const el = node instanceof Element ? node : node?.parentElement ?? null;
			return el?.closest(`[${SESSION_ATTR}]`)?.getAttribute(SESSION_ATTR) ?? null;
		}
		// 图片缩略图没有文件名，用它的预览 blob 的字节数认出是哪张；同一个预览地址只读一次
		const imageSizes = new Map();
		function imageSize(img) {
			const src = img?.currentSrc || img?.src || "";
			if (!src.startsWith("blob:")) return Promise.resolve(-1);
			let size = imageSizes.get(src);
			if (size === undefined) {
				size = fetch(src).then((res) => res.blob()).then((blob) => blob.size, () => -1);
				imageSizes.set(src, size);
			}
			return size;
		}
		async function readAttachmentRail(root) {
			const slot = root.querySelector('[data-composer-card] [data-slot="conversation.input.attachments"]');
			if (slot === null) return null;
			const names = [...slot.querySelectorAll('[class*="_card"][title]')].map((el) => el.getAttribute("title") ?? "");
			const imgs = [...slot.querySelectorAll('[class*="_imageItem"]')].map((item) => item.querySelector("img"));
			// 删掉或发出的图片，dsh 会回收它的预览地址；只留当前附件栏里还在的
			const live = new Set(imgs.map((img) => img?.currentSrc || img?.src || ""));
			for (const src of imageSizes.keys()) if (!live.has(src)) imageSizes.delete(src);
			const images = await Promise.all(imgs.map(imageSize));
			return { names, images };
		}
		/** 记下用户从文件选择、拖放、粘贴加进输入框的文件；归到输入框所在的会话（拖到页面别处时归到唯一的输入框） */
		function startAttachmentKeeper() {
			const inComposer = (target) => (target instanceof Element ? target : target?.parentElement ?? null)?.closest("[data-composer-card]") != null;
			const composerSession = (target) => {
				if (inComposer(target)) return sessionOfNode(target);
				const cards = document.querySelectorAll("[data-composer-card]");
				return cards.length === 1 ? sessionOfNode(cards[0]) : null;
			};
			const onChange = (event) => {
				const input = event.target;
				if (restoringAttachments || !(input instanceof HTMLInputElement) || input.type !== "file" || !inComposer(input)) return;
				attachmentKeeper.intake(sessionOfNode(input), [...(input.files ?? [])]);
			};
			const onDrop = (event) => {
				const files = [...(event.dataTransfer?.items ?? [])]
					.filter((item) => item.kind === "file" && item.webkitGetAsEntry?.()?.isDirectory !== true)
					.map((item) => item.getAsFile())
					.filter((file) => file !== null);
				if (files.length > 0) attachmentKeeper.intake(composerSession(event.target), files);
			};
			const onPaste = (event) => {
				const files = [...(event.clipboardData?.files ?? [])];
				if (files.length > 0 && inComposer(event.target)) attachmentKeeper.intake(sessionOfNode(event.target), files);
			};
			document.addEventListener("change", onChange, true);
			document.addEventListener("drop", onDrop, true);
			document.addEventListener("paste", onPaste, true);
			return () => {
				document.removeEventListener("change", onChange, true);
				document.removeEventListener("drop", onDrop, true);
				document.removeEventListener("paste", onPaste, true);
			};
		}
		/** 输入框挂在这个会话上时：先把丢掉的附件加回去，之后跟着附件栏更新（删掉、发送的不再保留） */
		function useAttachmentKeeper(sessionId, anchorRef) {
			useEffect(() => {
				const root = anchorRef.current?.closest(`[${SESSION_ATTR}]`) ?? null;
				if (root === null || sessionId === undefined || root.getAttribute(SESSION_ATTR) !== sessionId) return undefined;
				let disposed = false;
				const current = () => !disposed && root.isConnected && root.getAttribute(SESSION_ATTR) === sessionId;
				let reads = 0;
				const observer = new MutationObserver(() => {
					if (!current()) return;
					const read = ++reads;
					readAttachmentRail(root).then((rail) => {
						if (read === reads && rail !== null && current()) attachmentKeeper.reconcile(sessionId, rail);
					});
				});
				let timer;
				let tries = 0;
				const restore = async () => {
					const rail = await readAttachmentRail(root);
					if (disposed) return;
					const input = root.querySelector('[data-composer-card] input[type="file"]');
					if ((rail === null || input === null) && ++tries < 20) {
						timer = setTimeout(restore, 150);
						return;
					}
					if (rail !== null && input !== null && current()) {
						const files = attachmentKeeper.restorePlan(sessionId, rail);
						if (files.length > 0) {
							const transfer = new DataTransfer();
							for (const file of files) transfer.items.add(file);
							restoringAttachments = true;
							try {
								input.files = transfer.files;
								input.dispatchEvent(new Event("change", { bubbles: true }));
							} finally {
								restoringAttachments = false;
							}
						}
					}
					const card = root.querySelector("[data-composer-card]");
					if (card !== null) observer.observe(card, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });
				};
				restore();
				return () => {
					disposed = true;
					attachmentKeeper.leave(sessionId);
					clearTimeout(timer);
					observer.takeRecords();
					observer.disconnect();
				};
			}, [sessionId]);
		}
		const PLUGIN_ID = "dsh-pod-ui";
		const SUBAGENT_CHAT_ADDRESS = "dsh-resource://subagentchat/session/";
		const DISPATCH_FLASH_MS = 1600;
		const DONE_HOLD_MS = 700;
		const DONE_FLASH_MS = 900;
		// 上下文占用到这两个百分比时，Pod 角标分别变琥珀色、红色，提示该换新会话
		// 自动压缩约在 62.5% 触发，阈值要低于它才看得到：35% ≈ 9 万 token 变黄（该换新会话了），50% 变红
		const CONTEXT_WARN = 35;
		const CONTEXT_CRITICAL = 50;
		const REDUCED_MOTION = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

		/** 阻尼弹簧位移曲线 x(t)∈[0,1]（response 秒，damping 阻尼比），以及收敛所需毫秒数。 */
		function spring(response, damping) {
			const w = (2 * Math.PI) / response;
			const x = damping < 1
				? (t) => {
					const wd = w * Math.sqrt(1 - damping * damping);
					return 1 - Math.exp(-damping * w * t) * (Math.cos(wd * t) + ((damping * w) / wd) * Math.sin(wd * t));
				}
				: (t) => 1 - Math.exp(-w * t) * (1 + w * t);
			let settle = 0;
			for (let t = 0; t < 3; t += 0.004) if (Math.abs(1 - x(t)) > 0.002) settle = t;
			return { x, ms: Math.round((settle + 0.02) * 1000) };
		}
		const FLY_OUT = spring(0.5, 0.78); // 气泡从吉祥物飞进停靠带，轻微回弹
		const FLY_HOME = spring(0.45, 1); // 完成后飞回吉祥物，不回弹
		const SHIFT = spring(0.45, 0.85); // 其余气泡补位
		const NOD = spring(0.35, 0.55); // 吉祥物点头
		const POP_MS = FLY_HOME.ms + 40;
		// 页面刚打开的这段时间内，若落在空白会话上就自动切回主会话；之后（含热更新、用户主动「换新会话」）不再干预。
		// 只在页面刚打开时生效：插件热更新时模块会重新执行，不能把正在用的人拽回主会话
		const AUTO_RETURN_WINDOW_MS = 60000;
		const BOOT_SETTLE_MS = 350;
		const BOOT_TIMEOUT_MS = 6000; // 开屏最多挂这么久，无论结果如何都撤掉
		let autoReturnDone = false;
		let userActed = false;
		// 已归档的会话不能当主会话；由 apply() 跟着工作区快照同步
		let archivedSessions = new Set();
		let archivedReady = false;
		// 置顶的会话就是「模块」：不参与主会话判断，只在侧栏「模块」里出现
		let pinnedSessions = new Set();
		const MODULE_NAME_MAX = 6; // 模块名是一个身份，最多这么多个字
		// 主会话由服务端指定：置顶且名为「Pod」的会话。置顶和标题都存在服务端，手机、桌面看到的是同一个（多端同步）；
		// 手动改的标题会被 dsh 钉住，自动起名不会再覆盖它。
		const MAIN_TITLE = "Pod";
		// 主会话和没有专属目录的模块都在这里开会话（不跟着「当前所在的工作区」走，免得在 Inbox 里点「换新会话」开到 Inbox 目录去）
		// 工作目录与模块目录来自宿主半侧的行配置（GET /api/dsh-pod-ui/config）；拿到之前先用默认值（$HOME 未知时按 /home/dsh）。
		/*__POD_CONFIG__*/
		let podConfig = resolvePodConfig({}, null);
		let MAIN_DIR = podConfig.workDir;
		let MODULE_CATALOG = podConfig.modules;
		const podConfigStore = {
			version: 0,
			listeners: new Set(),
			get: () => podConfigStore.version,
			subscribe(listener) {
				podConfigStore.listeners.add(listener);
				return () => podConfigStore.listeners.delete(listener);
			},
			set(next) {
				podConfig = next;
				MAIN_DIR = next.workDir;
				MODULE_CATALOG = next.modules;
				podConfigStore.version += 1;
				for (const listener of podConfigStore.listeners) listener();
			}
		};
		const usePodConfig = () => useSyncExternalStore(podConfigStore.subscribe, podConfigStore.get);
		async function loadPodConfig() {
			try {
				const response = await fetch(POD_CONFIG_ROUTE.slice(1), { credentials: "same-origin", headers: { accept: "application/json" } });
				if (!response.ok) return podConfig;
				const body = await response.json();
				podConfigStore.set(resolvePodConfig(body, null));
			} catch {
				// 宿主半侧没起来（旧版本、离线预览）：保留默认值
			}
			return podConfig;
		}
		/** 第一次打开模块时目录可能还不存在，dsh 不肯在不存在的目录上登记工作区：先请宿主半侧建好。失败不拦，交给登记那一步报错。 */
		async function ensureDir(dir) {
			try {
				await fetch(POD_ENSURE_DIR_ROUTE.slice(1), {
					method: "POST",
					credentials: "same-origin",
					headers: { "content-type": "application/json", accept: "application/json" },
					body: JSON.stringify({ dir })
				});
			} catch {
				// 宿主半侧没起来（旧版本、离线预览）
			}
		}
		const PENDING_TTL_MS = 30 * 60 * 1000; // 开了新会话却迟迟没发消息，这么久后不再认领
		// 正在等认领的新会话：点了未建好的模块或「换新会话」后，第一条消息建出的会话归它
		let pendingBind = null;
		const pendingListeners = new Set();
		const notifyPending = () => pendingListeners.forEach((listener) => listener());
		/** 等认领的目标变了就重画（pendingBind 不是 React 状态）。 */
		function usePendingTick() {
			const [, tick] = useState(0);
			useEffect(() => {
				const listener = () => tick((n) => n + 1);
				pendingListeners.add(listener);
				return () => void pendingListeners.delete(listener);
			}, []);
		}

		const titleOf = (summary) => String(summary?.displayTitle ?? summary?.title ?? "").trim();
		// dsh 偶尔下发不带标题的摘要，显示名会退回成目录名（如 "ops"、"work"）；这时按目录认回模块名 / 主会话名
		const moduleNameOf = (summary) => {
			const title = titleOf(summary);
			if (title === MAIN_TITLE || MODULE_CATALOG.some((entry) => entry.name === title)) return title;
			const cwd = typeof summary?.cwd === "string" ? summary.cwd.replace(/\/+$/, "") : "";
			if (cwd === "" || title.toLowerCase() !== cwd.slice(cwd.lastIndexOf("/") + 1).toLowerCase()) return title;
			if (cwd === MAIN_DIR) return MAIN_TITLE;
			return MODULE_CATALOG.find((entry) => entry.dir === cwd)?.name ?? title;
		};

		function beginPending(target, byId) {
			// 空白会话不算「已有」：dsh 开新会话时会复用工作区里现成的空白草稿，它也该被认领
			const known = Object.keys(byId ?? {}).filter((id) => byId[id]?.blank !== true);
			pendingBind = { ...target, known: new Set(known), from: mainViewSessionId(byId ?? {}), sawDraft: false, since: Date.now() };
			document.documentElement.style.setProperty("--cc-ask", JSON.stringify(`向 ${target.name} 提问`));
			notifyPending();
		}

		function endPending() {
			pendingBind = null;
			document.documentElement.style.removeProperty("--cc-ask");
			notifyPending();
		}

		/** 为等认领的目标开会话（可能要先登记工作区）。失败时撤掉等认领，免得输入框一直写着「向 X 提问」，并告诉你没开成。 */
		function startPendingSession(startSession, dir) {
			Promise.resolve()
				.then(() => startSession(dir))
				.catch((error) => {
					endPending();
					console.error("pod-ui: 开新会话失败", error);
					window.alert(`新会话没开成：${error?.message ?? error}`);
				});
		}

		/** 侧栏/菜单里的模块：内置目录在前（建没建会话都列），再加你用「设为模块」放进来的其它置顶会话。 */
		function moduleEntries(byId, routerId) {
			const usable = (id) => id !== routerId && !archivedSessions.has(id) && byId?.[id] != null && byId[id].origin !== "subagent";
			const pinned = [...pinnedSessions].filter(usable);
			const used = new Set();
			const catalog = MODULE_CATALOG.map((entry) => {
				const id = pinned.find((candidate) => !used.has(candidate) && moduleNameOf(byId[candidate]) === entry.name);
				if (id !== undefined) used.add(id);
				return { ...entry, summary: id === undefined ? null : byId[id] };
			});
			const extra = pinned.filter((id) => !used.has(id)).map((id) => ({ name: moduleNameOf(byId[id]), desc: null, summary: byId[id] }));
			return [...catalog, ...extra].slice(0, MODULE_LIMIT);
		}

		/** 打开模块：会话建好了就直接进；还没建就开一个新会话，等第一条消息建出来后认领成这个模块。 */
		function openModuleEntry(entry, byId, openSession, startSession) {
			if (entry.summary != null) {
				endPending();
				openSession(entry.summary.id);
				return;
			}
			beginPending({ kind: "module", name: entry.name, dir: entry.dir ?? MAIN_DIR }, byId);
			startPendingSession(startSession, entry.dir ?? MAIN_DIR);
		}

		/** 新会话第一条消息发出后认领它：模块改名并置顶；新主会话改名「Pod」并置顶，旧主会话退下来。 */
		function usePendingBind(byId, bindSession) {
			useEffect(() => {
				const pending = pendingBind;
				if (pending === null || pending.bindingId != null || typeof bindSession !== "function") return;
				if (Date.now() - pending.since > PENDING_TTL_MS) {
					endPending();
					return;
				}
				const current = mainViewSessionId(byId);
				if (current === null) return;
				// 只认领在目标目录里新开的、还没置顶的会话：已有的模块 / 主会话（置顶的）、别的目录的会话一律不动
				// （以前点模块时恰逢摘要不全、又切去 Ops，Ops 会话被当成新会话改名成了 Inbox）
				const cwd = typeof byId[current]?.cwd === "string" ? byId[current].cwd.replace(/\/+$/, "") : "";
				const foreign = pinnedSessions.has(current) || (pending.dir != null && cwd !== "" && cwd !== pending.dir);
				// 刚点完、主视图还停在点之前那个别处的会话：新会话还没切过来，先等
				if (foreign && !pending.sawDraft && current === pending.from) return;
				if (pending.known.has(current) || foreign) {
					// 进过新会话又回到了已有会话：这次不建了
					if (pending.sawDraft || foreign) endPending();
					return;
				}
				pending.sawDraft = true;
				const summary = byId[current];
				if (summary == null || summary.blank === true) return;
				// 改名、置顶与旧主会话退位完成前，继续保留明确的认领目标。
				pending.bindingId = current;
				bindSession(pending, current)
					.catch((error) => console.error("pod-ui: 认领新会话失败", error))
					.finally(() => { if (pendingBind === pending) endPending(); });
			}, [byId, bindSession]);
		}
		let bootingActive = false;
		const bootingListeners = new Set();
		function setBooting(active) {
			const next = Boolean(active);
			if (next) document.documentElement.setAttribute("data-cc-booting", "");
			else document.documentElement.removeAttribute("data-cc-booting");
			if (bootingActive === next) return;
			bootingActive = next;
			for (const listener of bootingListeners) listener(next);
		}
		function useBooting() {
			const [booting, setState] = useState(bootingActive);
			useEffect(() => {
				bootingListeners.add(setState);
				setState(bootingActive);
				return () => { bootingListeners.delete(setState); };
			}, []);
			return booting;
		}
		let heroGuideMountCount = 0;
		function finishAutoReturn() {
			autoReturnDone = true;
			setBooting(false);
		}
		const CARD_POLL_MS = 1000;
		const BRAND_GLYPH = 30;
		// 侧栏模块列表：最多列这么多个
		const MODULE_LIMIT = 12;
		// 模块头像：Pod 同族字形（一个大圆 + 两颗小圆），每个内置模块固定一种颜色和一种排布，互不撞；
		// 颜色取原型那组饱和度相近的色板，放在一起协调。新模块按名字从这几种里轮一个。
		const MODULE_LOOKS = {
			Inbox: { color: "#f59e0b", wk: "#d97706", core: [28, 30], sats: [[50, 46, 8], [36, 56, 3.5]] },
			Todo: { color: "#14a38b", wk: "#0f8f79", core: [26, 34], sats: [[50, 20, 7], [52, 44, 5]] },
			Ops: { color: "#7c5cff", wk: "#7c5cff", core: [36, 36], sats: [[14, 22, 7], [16, 46, 4]] },
			Surf: { color: "#2f9bff", wk: "#1d7fe0", core: [34, 40], sats: [[18, 14, 6], [52, 18, 4.5]] },
			NAS: { color: "#5c6bc0", wk: "#5c6bc0", core: [40, 27], sats: [[16, 47, 8], [11, 25, 4.5]] },
			Cinema: { color: "#ef5d8a", wk: "#d6457a", core: [32, 38], sats: [[32, 10, 6.5], [54, 22, 4]] },
			Radar: { color: "#e2543a", wk: "#e2543a", core: [30, 34], sats: [[52, 14, 6], [14, 52, 4.5]] }
		};
		const MODULE_LOOK_LIST = Object.values(MODULE_LOOKS);
		const EMPTY_IDS = [];

		// 最终回复的 markdown 容器；它的直接子元素就是一段段气泡
		const RESPONSE_MD = '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"] > [data-slot] [class*="_markdown"]';
		const USER_BUBBLE = ':is([data-chat-flow-kind="user"], [data-chat-flow-kind="steering"], [data-chat-flow] [class*="_userStack"]) [class*="_bubble"]';
		// 一轮中途的回复文本：之后又调了工具，所以被 dsh 算作过程成员（最终回答带 data-turn-process-answer）
		const MID_RESPONSE = '[data-chat-flow-kind="assistant-step"][data-chat-group-part="response"][data-turn-process-member]';
		const REVEAL_MAX = 24; // 一条回复最多逐个揭示这么多段，再多就一次全出
		// data-cc-shown="N"：只显示前 N 段，其余先藏起来，等「正在输入」后再出
		const REVEAL_HIDE_RULES = Array.from({ length: REVEAL_MAX }, (_, i) => `${RESPONSE_MD}[data-cc-shown="${i + 1}"] > :nth-child(n+${i + 2}) { display: none; }`).join("\n");
		const REVEAL_BASE_MS = 450; // 每段之间的停顿：基础值 + 按上一段字数加一点，像在打字
		const REVEAL_PER_CHAR_MS = 6;
		const REVEAL_CAP_MS = 1600;
		const REVEAL_TOTAL_MS = 1500; // 一条回复逐段等待的累计上限，超出后剩下的段一次全出
		const REVEAL_IDLE_POLL_MS = 300;
		const REVEAL_IDLE_MS = 6000; // 这么久没有新段，就认为回复写完了
		const MOUNT_BATCH = 4; // 一次回调新增超过这么多条流水项，视为整页/切会话挂载，不做揭示

		// 只有这几处得认文案（dsh 没给别的标记），dsh 只有中、英两套文案，两种都列上
		const TEXT = {
			workspaceWrite: ["工作区内修改", "Workspace Write"],
			openSidebar: ["打开侧边栏", "Open sidebar"],
			moreActions: ["更多操作", "More actions"],
			downloadLog: ["下载 Session 日志", "Download session log"],
			settings: ["设置", "Settings"]
		};
		const anyLabel = (op, texts) => `:is(${texts.map((t) => `[aria-label${op}="${t}"]`).join(", ")})`;
		// 其余要隐藏或代理的原生元素按 data-slot 和结构认，不按 aria-label 文案认：dsh 跟随浏览器语言切换中英文，文案选择器在英文界面里匹配不上
		const NATIVE = {
			crumbs: 'nav[class*="_crumbs"]',
			panels: '[data-slot="sidebar"] nav[class*="_panelList"]',
			turnNav: 'nav:has(> [class*="_scroller"])',
			context: 'button[aria-haspopup="dialog"][aria-label*="%"]',
			// 同一栏里还可能有「在应用中打开」等别的下拉按钮，只能按文案认出 Session 导出的「更多操作」
			moreOps: `button${anyLabel("", TEXT.moreActions)}`,
			railToggle: 'button:has(> [class*="_railMark"] .cc-pod-wrap)'
		};

		const CSS = `
/* 唯一入口：隐藏新建会话按钮与会话列表区（类名来自 ui-sidebar 的 CSS module，升级后需复核） */
[class*="_newSession"] { display: none !important; }
/* 品牌按钮整体不再响应点击（原本点击即新建会话），只让吉祥物和名字可点，点开菜单 */
button[class*="_brand"]:has(.cc-brand-hit) { pointer-events: none; }
.cc-brand-hit { pointer-events: auto; cursor: pointer; }
[class*="_brandIdentity"]:has(.cc-brand-hit) { gap: 10px; }
/* 中文字体：dsh 自带字体列表只有 macOS / Windows 字体，且页面 lang="en"，Linux 上中文会落到日文字形、数字落到衬线体；显式点名简体中文字体（Linux 用 Noto/思源/文泉驿），最后兜底 sans-serif */
html body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", "Noto Sans SC", "Source Han Sans SC", "WenQuanYi Micro Hei", sans-serif; }
/* 对话列与输入框放宽：用 dsh 预留的 --dsh-chat-user-width（原为最宽 920px） */
body {
	--dsh-chat-user-width: min(calc(100% - 64px), 1100px);
	/* Glow 浅色主题：暖灰纸感底色 #F1F0ED + 钴蓝/青/橙微光 */
	--dsw-alias-bg-base: #F1F0ED;
	--dsw-alias-bg-layer-1: #F1F0ED;
	--dsw-alias-bg-layer-2: #F7F6F3;
	--dsw-alias-bg-layer-3: #E9E7E2;
	--dsw-alias-bg-module-platform: #EAE8E3;
	--dsw-alias-interactive-bg-hover: rgba(20, 19, 25, .055);
	--dsw-alias-interactive-bg-active: rgba(47, 107, 255, .10);
	--dsw-alias-border-l3: rgba(20, 19, 25, .10);
	--dsw-alias-border-l4: rgba(20, 19, 25, .07);
	--dsw-alias-label-primary: #141319;
	--dsw-alias-label-secondary: #585663;
	--dsw-alias-label-tertiary: #8A8794;
	--cc-accent: #2F6BFF;
	--cc-glow-orange: #E07A2E;
	--cc-glow-blue: #2F6BFF;
	--cc-glow-teal: #14A3A8;
	background-color: #F1F0ED !important;
}
body[data-ds-dark-theme] {
	/* Glow 深色主题：极深蓝黑 #060609 + 紫黑卡片面 #141319 + 冷白文字 #F4F2F8 */
	--dsw-alias-bg-base: #060609;
	--dsw-alias-bg-layer-1: #0B0B10;
	--dsw-alias-bg-layer-2: #141319;
	--dsw-alias-bg-layer-3: #1B1A23;
	--dsw-alias-bg-module-platform: #0E0E14;
	--dsw-alias-interactive-bg-hover: rgba(244, 242, 248, .07);
	--dsw-alias-interactive-bg-active: rgba(47, 107, 255, .18);
	--dsw-alias-border-l3: rgba(244, 242, 248, .09);
	--dsw-alias-border-l4: rgba(244, 242, 248, .06);
	--dsw-alias-label-primary: #F4F2F8;
	--dsw-alias-label-secondary: #B2AFC0;
	--dsw-alias-label-tertiary: #7B788A;
	--cc-accent: #2F6BFF;
	background-color: #060609 !important;
}
/* 代码块：dsh 深色主题给标题栏和 <pre> 各铺了一层不透明的近黑底，盖住了外层代码卡片的 Glow 磨砂玻璃；让它们透出卡片。
   标题栏是 sticky 的，长代码滚到它下面时靠 backdrop 模糊遮住，不再用实色底 */
body[data-ds-dark-theme] .md-code-block pre[class*="_plain"],
body[data-ds-dark-theme] .md-code-block pre[class*="_highlighted"],
body[data-ds-dark-theme] .md-code-block [class*="_bannerWrap"] [class*="_header"] { background: transparent !important; }
body[data-ds-dark-theme] .md-code-block [class*="_bannerWrap"] {
	background: transparent !important;
	-webkit-backdrop-filter: blur(18px) saturate(1.5);
	backdrop-filter: blur(18px) saturate(1.5);
}
/* 漂浮微光背景场（右侧/主对话区）+ 磨砂玻璃卡片质感（Glow 风格）。
   只画在最外层的布局框上：对话区（ChatView）和轮次导航的类名也带 _frame，各画一层会按自身尺寸定位光斑，载入历史时对话区只有一行高，就成了一条与主区域割裂的色带 */
[data-slot="root"] > [class*="_frame"] {
	background-color: var(--dsw-alias-bg-base);
	background-image:
		radial-gradient(760px 500px at 86% 10%, rgba(47, 107, 255, .14), transparent 70%),
		radial-gradient(640px 440px at 24% 88%, rgba(20, 163, 168, .13), transparent 72%),
		radial-gradient(520px 360px at 66% 54%, rgba(224, 122, 46, .10), transparent 70%);
}
body[data-ds-dark-theme] [data-slot="root"] > [class*="_frame"] {
	background-image:
		radial-gradient(780px 520px at 86% 10%, rgba(47, 107, 255, .22), transparent 68%),
		radial-gradient(660px 460px at 24% 88%, rgba(20, 163, 168, .18), transparent 70%),
		radial-gradient(540px 380px at 66% 54%, rgba(224, 122, 46, .14), transparent 68%);
}
/* 避免内部容器用纯色盖住底部的微光场；顶栏、右侧栏与全局侧边栏统一采用 Glow 磨砂玻璃 + 环境微光 */
[data-slot="main"] > *, [class*="_scroll"]:has(> [data-chat-flow]) {
	background-color: transparent !important;
}
[class*="_header"]:has(> [data-slot="conversation.session.header"]),
[class*="_headerBlank"] {
	background: transparent !important;
	border-bottom: 0 !important;
}
[data-slot="sidebar"] > [class*="_root"] {
	background-color: rgba(247, 246, 243, .74) !important;
	background-image:
		radial-gradient(280px 240px at 16% 6%, rgba(47, 107, 255, .12), transparent 72%),
		radial-gradient(260px 240px at 85% 58%, rgba(20, 163, 168, .09), transparent 74%),
		radial-gradient(240px 200px at 20% 94%, rgba(224, 122, 46, .08), transparent 72%) !important;
	backdrop-filter: blur(26px) saturate(155%);
	-webkit-backdrop-filter: blur(26px) saturate(155%);
	border-right: 1px solid rgba(47, 107, 255, .10) !important;
	box-shadow: -1px 0 0 rgba(255, 255, 255, .75) inset;
}
body[data-ds-dark-theme] [data-slot="sidebar"] > [class*="_root"] {
	background-color: rgba(12, 12, 18, .76) !important;
	background-image:
		radial-gradient(280px 240px at 16% 6%, rgba(47, 107, 255, .18), transparent 72%),
		radial-gradient(260px 240px at 85% 58%, rgba(20, 163, 168, .12), transparent 74%),
		radial-gradient(240px 200px at 20% 94%, rgba(224, 122, 46, .09), transparent 72%) !important;
	border-right-color: rgba(129, 148, 255, .14) !important;
	box-shadow: -1px 0 0 rgba(244, 242, 248, .06) inset;
}
[data-slot="sidebar-right"] > * {
	background-color: rgba(247, 246, 243, .72) !important;
	backdrop-filter: blur(24px) saturate(145%);
	-webkit-backdrop-filter: blur(24px) saturate(145%);
	border-left: 1px solid rgba(47, 107, 255, .10);
}
body[data-ds-dark-theme] [data-slot="sidebar-right"] > * {
	background-color: rgba(12, 12, 18, .76) !important;
	border-left-color: rgba(129, 148, 255, .14);
}
[data-composer-card] {
	background: linear-gradient(135deg, rgba(47, 107, 255, .09), rgba(20, 163, 168, .08) 52%, rgba(224, 122, 46, .08)), rgba(255, 255, 255, .72) !important;
	backdrop-filter: blur(22px) saturate(150%);
	-webkit-backdrop-filter: blur(22px) saturate(150%);
	border: 1px solid rgba(47, 107, 255, .22) !important;
	box-shadow: 0 12px 32px -14px rgba(47, 107, 255, .28), 0 0 22px -10px rgba(20, 163, 168, .22), 0 1px 0 rgba(255, 255, 255, .86) inset !important;
	transition: border-color .22s ease, box-shadow .22s ease;
}
[data-composer-card]:focus-within {
	border-color: rgba(47, 107, 255, .38) !important;
	box-shadow: 0 14px 36px -14px rgba(47, 107, 255, .36), 0 0 26px -8px rgba(20, 163, 168, .28), 0 1px 0 rgba(255, 255, 255, .90) inset !important;
}
body[data-ds-dark-theme] [data-composer-card] {
	background: linear-gradient(135deg, rgba(47, 107, 255, .18), rgba(20, 163, 168, .13) 52%, rgba(224, 122, 46, .11)), rgba(20, 19, 25, .72) !important;
	border: 1px solid rgba(129, 148, 255, .30) !important;
	box-shadow: 0 16px 40px -14px rgba(47, 107, 255, .38), 0 0 26px -10px rgba(20, 163, 168, .26), 0 0 20px -12px rgba(224, 122, 46, .20), 0 1px 0 rgba(244, 242, 248, .14) inset !important;
}
body[data-ds-dark-theme] [data-composer-card]:focus-within {
	border-color: rgba(129, 148, 255, .46) !important;
	box-shadow: 0 18px 44px -14px rgba(47, 107, 255, .48), 0 0 30px -8px rgba(20, 163, 168, .32), 0 0 22px -10px rgba(224, 122, 46, .24), 0 1px 0 rgba(244, 242, 248, .18) inset !important;
}
.cc-menu, [role="menu"]:not(.cc-menu) {
	backdrop-filter: blur(22px) saturate(150%);
	-webkit-backdrop-filter: blur(22px) saturate(150%);
}
.cc-menu {
	background: linear-gradient(145deg, rgba(47, 107, 255, .06), rgba(20, 163, 168, .04) 55%, rgba(224, 122, 46, .04)), rgba(255, 255, 255, .82) !important;
	border: 1px solid rgba(47, 107, 255, .18) !important;
	box-shadow: 0 18px 44px -16px rgba(47, 107, 255, .28), 0 1px 0 rgba(255, 255, 255, .85) inset !important;
}
body[data-ds-dark-theme] .cc-menu {
	background: linear-gradient(145deg, rgba(47, 107, 255, .14), rgba(20, 163, 168, .09) 55%, rgba(224, 122, 46, .07)), rgba(20, 19, 25, .84) !important;
	border: 1px solid rgba(129, 148, 255, .26) !important;
	box-shadow: 0 20px 48px -16px rgba(0, 0, 0, .65), 0 0 24px -10px rgba(47, 107, 255, .36), 0 1px 0 rgba(244, 242, 248, .12) inset !important;
}

/* 精简第一档：只藏不删，原生元素仍在页面里（优先用 dsh 的 data-slot / aria 名，升级时比哈希类名稳） */
/* 顶栏：会话标题、标准模式、子智能体与后台任务计数（计数与输入框上方的气泡重复） */
${NATIVE.crumbs}, [data-slot="conversation.session.header.actions"] > :not(.cc-head) { display: none !important; }
/* 输入框下方统计行：速度、缓存命中、上下文占用；上下文改由 Pod 角标在超过阈值时提示 */
[data-composer-dock] [data-composer-stat], [data-composer-dock] > :has(> ${NATIVE.context}) { display: none !important; }
/* 访问模式是默认的「工作区内修改」时不显示；切到其他模式会重新出现 */
[data-slot="conversation.input.permission"]:has(button${anyLabel("$", TEXT.workspaceWrite)}) { display: none !important; }
/* 精简第二档：入口已收进 Pod 菜单和右上「···」，隐藏原生入口（仍在页面里，菜单通过代理点击使用它们） */
${NATIVE.panels}, [data-slot="settings.launcher"] { display: none !important; }
/* 页签行不能 display:none：dsh 按可用宽度把放不下的视图挤进溢出菜单，宽度为 0 时「轨迹」等会消失。压成 0 高且不可见，宽度照留 */
div:has(> [data-conversation-tabs]) { height: 0 !important; min-height: 0 !important; overflow: hidden !important; visibility: hidden !important; margin: 0 !important; padding: 0 !important; border: 0 !important; }
div:has(> [data-schedule-reminder-entry]), [data-slot="conversation.session.header.utilities"] span:has(> ${NATIVE.moreOps}), [class*="_headerUtilities"] [class*="_headerMenuButton"], [class*="_headerUtilities"] [data-slot="contextMenu.button"], [data-sidebar-right-expand] { display: none !important; }
/* 隐藏每轮对话底部的「已编辑 N 个文件」diff 卡片（显式交付的 [data-presented-files-row] 仍保留） */
[data-chat-flow] [data-changed-files],
[data-chat-flow-kind="turn-tail"]:has(> [data-slot] > [data-changed-files]:only-child) { display: none !important; }
[data-chat-flow] [data-after-changes] { margin-top: 0 !important; }
/* 回复下方的操作行和右侧轮次导航：悬停或键盘聚焦时才出现 */
@media (hover: hover) {
	[data-actions-reveal] [data-clock] { opacity: 0; transition: opacity .18s ease; }
	[data-actions-reveal]:hover [data-clock], [data-actions-reveal]:focus-within [data-clock] { opacity: 1; }
	${NATIVE.turnNav} { opacity: 0; transition: opacity .2s ease; }
	${NATIVE.turnNav}:hover, ${NATIVE.turnNav}:focus-within { opacity: 1; }
}

.cc-mascot {
	position: relative; display: inline-block; flex: none; vertical-align: middle;
	transform-origin: 50% 95%; -webkit-user-select: none; user-select: none;
	filter: drop-shadow(1px 0 0 #fff) drop-shadow(-1px 0 0 #fff) drop-shadow(0 1px 0 #fff) drop-shadow(0 -1px 0 #fff);
}
[data-ds-dark-theme] .cc-mascot { filter: drop-shadow(0 6px 14px rgba(0, 0, 0, .55)); }
.cc-sprite {
	position: absolute; inset: 0; background-repeat: no-repeat; background-position: 0 0;
	background-size: calc(var(--sprite-width) * var(--sprite-frames)) 100%;
	opacity: 0; transition: opacity .2s; pointer-events: none;
}
.cc-sprite[data-active] {
	opacity: 1; animation: cc-sprite-frames var(--sprite-duration) steps(var(--sprite-frames)) infinite;
}
.cc-mascot[data-cc-state="sleep"] .cc-sprite { animation-duration: 5.4s; }
.cc-mascot[data-cc-state="sleep"]::after {
	content: "Zzz"; position: absolute; top: 5%; right: 0; color: var(--cc-accent);
	font-size: 12px; font-weight: 700; pointer-events: none;
}

/* Pod 字形：大圆是 Router，两个小圆是 Worker。平时静止，只在状态变化时动。 */
.cc-pod { display: block; flex: none; overflow: visible; color: #4d6bfe; fill: currentColor; }
[data-ds-dark-theme] .cc-pod { color: #8194ff; }
.cc-pod * { transform-box: view-box; }
.cc-pod-core, .cc-pod-sats, .cc-pod-bud { transform-origin: 24px 37px; }
.cc-pod-bud { opacity: 0; }
.cc-pod[data-cc-state="thinking"] .cc-pod-sats { animation: cc-pod-orbit 2.4s cubic-bezier(.45, 0, .55, 1) infinite alternate; }
.cc-pod[data-cc-state="dispatch"] .cc-pod-bud { animation: cc-pod-bud .9s cubic-bezier(.2, .8, .2, 1) both; }
.cc-pod[data-cc-state="dispatch"] .cc-pod-core { animation: cc-pod-squash .5s cubic-bezier(.2, .8, .2, 1); }
.cc-pod[data-cc-state="done"] .cc-pod-s1 { animation: cc-pod-merge .8s cubic-bezier(.5, 0, .2, 1) both; }
.cc-pod[data-cc-state="done"] .cc-pod-core { animation: cc-pod-gulp .8s cubic-bezier(.2, .8, .2, 1) .35s; }
/* 品牌字：用界面本身的字体（和侧栏、对话同一套），粗体、略收字距；不再用圆体 */
.cc-brand-name { font-size: 19px; font-weight: 700; letter-spacing: -.02em; font-family: inherit; }
.cc-pod-wrap { position: relative; display: inline-flex; flex: none; }
.cc-pod-badge {
	position: absolute; right: -3px; bottom: -3px; width: 10px; height: 10px; border-radius: 50%; pointer-events: none;
	background: #f59e0b; box-shadow: 0 0 0 2px var(--dsw-alias-bg-base, #fff); animation: cc-badge-in .35s cubic-bezier(.2, .8, .2, 1);
}
.cc-pod-badge[data-level="critical"] { background: #ef4444; }
@keyframes cc-badge-in { from { transform: scale(0); } }
/* 新会话页：吉祥物和输入框之间留一道空隙，不贴着。display:block 让它不落在一行文字里，点空白处就不会在它旁边放出光标 */
.cc-hero-mark { display: block; margin: -30px auto 0; user-select: none; }
/* 新手引导卡：保留标志性的外置星铃立绘站在卡片上沿，卡内与 Glow 磨砂体系统一排版，开屏期隐藏防止穿透闪动 */
html[data-cc-booting] .cc-guide { visibility: hidden !important; pointer-events: none !important; animation: none !important; }
.cc-guide {
	position: fixed; z-index: 60; box-sizing: border-box;
	display: flex; flex-direction: column; align-items: center;
	color: var(--dsw-alias-label-primary, #141319); font-size: 13px; line-height: 1.5;
	--cc-guide-accent: var(--cc-accent, #2F6BFF);
	animation: cc-guide-in .24s cubic-bezier(.22, 1, .36, 1) both;
}
.cc-guide-mascot {
	position: relative; z-index: 0; flex: none; display: block;
	width: auto; max-width: 100%; object-fit: contain;
	margin-bottom: -1px;
	filter: drop-shadow(0 8px 16px rgba(31, 42, 89, .18));
	user-select: none; pointer-events: none;
}
[data-ds-dark-theme] .cc-guide-mascot { filter: drop-shadow(0 8px 18px rgba(0, 0, 0, .52)); }
.cc-guide-body {
	position: relative; z-index: 1;
	width: 100%; min-height: 0; overflow: hidden; box-sizing: border-box;
	display: flex; flex-direction: column; gap: 11px;
	padding: 18px 20px 15px; text-align: left;
	border-radius: 24px; corner-shape: round !important;
	border: 1px solid color-mix(in srgb, var(--cc-guide-accent) 22%, rgba(255, 255, 255, .6));
	background:
		radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--cc-guide-accent) 11%, transparent), transparent 62%),
		linear-gradient(145deg, rgba(47, 107, 255, .05), rgba(20, 163, 168, .04) 55%, rgba(224, 122, 46, .03)),
		rgba(255, 255, 255, .86);
	backdrop-filter: blur(22px) saturate(150%); -webkit-backdrop-filter: blur(22px) saturate(150%);
	box-shadow:
		0 20px 48px -22px rgba(20, 30, 80, .34),
		0 0 24px -12px color-mix(in srgb, var(--cc-guide-accent) 34%, transparent),
		0 1px 0 rgba(255, 255, 255, .92) inset;
}
.cc-guide-scroll {
	flex: 1 1 auto; min-height: 0; overflow-y: auto; overscroll-behavior: contain;
	display: flex; flex-direction: column; gap: 11px;
}
[data-ds-dark-theme] .cc-guide { color: #f0eff6; --cc-guide-accent: var(--cc-accent, #8194ff); }
[data-ds-dark-theme] .cc-guide-body {
	border-color: color-mix(in srgb, var(--cc-guide-accent) 34%, rgba(255, 255, 255, .10));
	background:
		radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--cc-guide-accent) 20%, transparent), transparent 62%),
		linear-gradient(145deg, rgba(47, 107, 255, .13), rgba(20, 163, 168, .08) 55%, rgba(224, 122, 46, .06)),
		rgba(20, 19, 25, .88);
	box-shadow:
		0 24px 56px -20px rgba(0, 0, 0, .72),
		0 0 28px -10px color-mix(in srgb, var(--cc-guide-accent) 44%, transparent),
		0 1px 0 rgba(244, 242, 248, .14) inset;
}
.cc-guide-head { display: flex; align-items: center; gap: 12px; min-width: 0; }
.cc-guide-head .cc-av { width: 38px; height: 38px; flex: none; }
.cc-guide-intro { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.cc-guide-kicker {
	display: inline-flex; align-items: center; gap: 6px; width: fit-content;
	padding: 2px 9px 2px 7px; border-radius: 999px; corner-shape: round !important;
	font-size: 11px; font-weight: 600; letter-spacing: .02em;
	color: var(--cc-guide-accent);
	background: color-mix(in srgb, var(--cc-guide-accent) 12%, transparent);
	border: 1px solid color-mix(in srgb, var(--cc-guide-accent) 20%, transparent);
}
.cc-guide-kicker-dot {
	width: 6px; height: 6px; border-radius: 50%; flex: none;
	background: var(--cc-guide-accent);
	box-shadow: 0 0 0 2px color-mix(in srgb, var(--cc-guide-accent) 24%, transparent);
}
.cc-guide-title {
	margin: 0; font-size: 16px; font-weight: 700; line-height: 1.3; letter-spacing: -.015em;
	color: var(--dsw-alias-label-primary, #141319);
}
[data-ds-dark-theme] .cc-guide-title { color: #f5f4fa; }
.cc-guide-say {
	margin: 0; font-size: 13px; line-height: 1.55;
	color: var(--dsw-alias-label-secondary, #525970);
}
[data-ds-dark-theme] .cc-guide-say { color: #b7bbd0; }
.cc-guide-checks {
	display: flex; flex-direction: column; gap: 6px;
	padding: 9px 12px; border-radius: 14px; corner-shape: round !important;
	background: color-mix(in srgb, var(--cc-guide-accent) 5%, rgba(247, 248, 252, .72));
	border: 1px solid color-mix(in srgb, var(--cc-guide-accent) 14%, rgba(20, 30, 80, .06));
}
[data-ds-dark-theme] .cc-guide-checks {
	background: rgba(255, 255, 255, .04);
	border-color: rgba(129, 148, 255, .18);
}
.cc-guide-check {
	display: flex; align-items: center; justify-content: space-between; gap: 10px;
	min-height: 22px; font-size: 12.5px; line-height: 1.4;
}
.cc-guide-check-main { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.cc-guide-check-icon {
	flex: none; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center;
	color: #d97706;
}
.cc-guide-check[data-ready] .cc-guide-check-icon { color: var(--cc-ok, #14a388); }
.cc-guide-check-icon svg { width: 16px; height: 16px; display: block; }
.cc-guide-check-name { font-weight: 600; color: inherit; white-space: nowrap; }
.cc-guide-check-hint {
	font-size: 11.5px; font-weight: 500; line-height: 1.3;
	padding: 2px 8px; border-radius: 999px; corner-shape: round !important;
	color: #b45309; background: rgba(245, 158, 11, .12);
	border: 1px solid rgba(245, 158, 11, .22);
	text-align: right; word-break: break-word;
}
.cc-guide-check[data-ready] .cc-guide-check-hint {
	color: #0f8f79; background: rgba(20, 163, 136, .11);
	border-color: rgba(20, 163, 136, .22); white-space: nowrap;
}
[data-ds-dark-theme] .cc-guide-check-hint { color: #fbbf24; background: rgba(245, 158, 11, .15); border-color: rgba(245, 158, 11, .28); }
[data-ds-dark-theme] .cc-guide-check[data-ready] .cc-guide-check-hint { color: #4de0c5; background: rgba(20, 163, 136, .16); border-color: rgba(20, 163, 136, .30); }
.cc-guide-steps {
	list-style: none; margin: 0; padding: 0;
	display: flex; flex-direction: column; gap: 7px;
}
.cc-guide-step {
	display: flex; align-items: flex-start; gap: 9px;
	font-size: 12.5px; line-height: 1.5;
	color: var(--dsw-alias-label-secondary, #474e66);
}
[data-ds-dark-theme] .cc-guide-step { color: #c5c8dc; }
.cc-guide-step-num {
	flex: none; width: 18px; height: 18px; margin-top: 1px;
	display: inline-grid; place-items: center; border-radius: 50%; corner-shape: round !important;
	font-size: 11px; font-weight: 700;
	color: var(--cc-guide-accent);
	background: color-mix(in srgb, var(--cc-guide-accent) 12%, transparent);
}
.cc-guide-step-text { min-width: 0; flex: 1; }
.cc-guide-actions {
	flex: none;
	display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
	padding-top: 12px;
	border-top: 1px solid color-mix(in srgb, var(--cc-guide-accent) 12%, rgba(20, 30, 80, .07));
}
[data-ds-dark-theme] .cc-guide-actions { border-top-color: rgba(255, 255, 255, .09); }
.cc-guide-actions-main { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }
.cc-guide-actions button {
	display: inline-flex; align-items: center; justify-content: center; gap: 6px;
	border-radius: 999px; corner-shape: round !important;
	padding: 6px 14px; min-height: 32px;
	font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer;
	transition: background .16s ease, border-color .16s ease, transform .14s ease, box-shadow .18s ease, opacity .16s ease;
}
.cc-guide-actions button:active { transform: scale(.97); }
.cc-guide-actions button:focus-visible { outline: 2px solid var(--cc-guide-accent); outline-offset: 2px; }
.cc-guide-actions .cc-guide-later {
	padding-left: 6px; padding-right: 8px;
	border: 1px solid transparent; background: transparent;
	font-weight: 500; color: var(--dsw-alias-label-tertiary, #7b8196);
}
.cc-guide-actions .cc-guide-later:hover { color: var(--dsw-alias-label-primary, #141319); background: rgba(20, 30, 80, .05); }
[data-ds-dark-theme] .cc-guide-actions .cc-guide-later { color: #969bb2; }
[data-ds-dark-theme] .cc-guide-actions .cc-guide-later:hover { color: #f0eff6; background: rgba(255, 255, 255, .07); }
.cc-guide-actions .cc-guide-done {
	border: 1px solid color-mix(in srgb, var(--cc-guide-accent) 22%, rgba(20, 30, 80, .10));
	background: rgba(255, 255, 255, .72); color: inherit;
}
.cc-guide-actions .cc-guide-done:hover {
	background: rgba(255, 255, 255, .96);
	border-color: color-mix(in srgb, var(--cc-guide-accent) 36%, rgba(20, 30, 80, .14));
}
[data-ds-dark-theme] .cc-guide-actions .cc-guide-done {
	background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .14); color: #ecebf4;
}
[data-ds-dark-theme] .cc-guide-actions .cc-guide-done:hover { background: rgba(255, 255, 255, .11); border-color: rgba(255, 255, 255, .22); }
.cc-guide-actions .cc-guide-go {
	border: 1px solid transparent; padding: 6px 16px;
	background: linear-gradient(135deg, var(--cc-guide-accent), color-mix(in srgb, var(--cc-guide-accent) 82%, #1d4ed8));
	color: #fff;
	box-shadow: 0 8px 20px -10px color-mix(in srgb, var(--cc-guide-accent) 85%, transparent), 0 1px 0 rgba(255, 255, 255, .28) inset;
}
.cc-guide-actions .cc-guide-go:hover {
	transform: translateY(-1px);
	box-shadow: 0 12px 24px -10px color-mix(in srgb, var(--cc-guide-accent) 95%, transparent), 0 1px 0 rgba(255, 255, 255, .34) inset;
}
.cc-guide-actions .cc-guide-go svg { width: 14px; height: 14px; flex: none; }
.cc-guide[data-compact="1"] .cc-guide-body { padding: 13px 16px 11px; gap: 8px; border-radius: 20px; }
.cc-guide[data-compact="1"] .cc-guide-scroll { gap: 7px; }
.cc-guide[data-compact="1"] .cc-guide-head { gap: 9px; }
.cc-guide[data-compact="1"] .cc-guide-head .cc-av { width: 32px; height: 32px; }
.cc-guide[data-compact="1"] .cc-guide-title { font-size: 14.5px; }
.cc-guide[data-compact="1"] .cc-guide-say { font-size: 12px; line-height: 1.42; }
.cc-guide[data-compact="1"] .cc-guide-checks { padding: 6px 10px; gap: 4px; border-radius: 12px; }
.cc-guide[data-compact="1"] .cc-guide-check { min-height: 20px; font-size: 12px; }
.cc-guide[data-compact="1"] .cc-guide-steps { gap: 4px; }
.cc-guide[data-compact="1"] .cc-guide-step { font-size: 12px; line-height: 1.4; gap: 7px; }
.cc-guide[data-compact="1"] .cc-guide-actions { padding-top: 8px; }
.cc-guide[data-compact="1"] .cc-guide-actions button { min-height: 30px; padding: 5px 12px; font-size: 12px; }
@media (max-width: 520px) {
	.cc-guide-mascot { max-height: 84px; margin-bottom: -1px; }
	.cc-guide-body { padding: 14px 14px 11px; gap: 9px; border-radius: 20px; }
	.cc-guide-scroll { gap: 8px; }
	.cc-guide-head { gap: 10px; }
	.cc-guide-head .cc-av { width: 34px; height: 34px; }
	.cc-guide-check { flex-wrap: wrap; gap: 6px; }
	.cc-guide-actions button { min-height: 34px; }
}
@keyframes cc-guide-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
@media (prefers-reduced-motion: reduce) { .cc-guide { animation: none; } }
/* 点页面空白处不显示闪动的光标（Edge 的「插入符浏览」F7 打开时，点哪儿都会放一个光标）；能输入的地方照常显示 */
body { caret-color: transparent; }
input, textarea, select, [contenteditable]:not([contenteditable="false"]) { caret-color: auto; }
[data-composer-card], [data-composer-card] * { caret-color: transparent !important; }
[data-composer-card]:focus-within, [data-composer-card]:focus-within * { caret-color: auto !important; }

.cc-menu {
	position: fixed; z-index: 1000; min-width: 210px; padding: 6px; border-radius: 12px;
	background: var(--dsw-alias-bg-base, #fff); color: var(--dsw-alias-label-primary, #1b2240);
	border: .5px solid var(--dsw-alias-border-l3, #d9deec); box-shadow: 0 16px 40px -18px rgba(20, 30, 80, .45);
	animation: cc-rise .2s ease-out;
	/* 菜单都挂在页面顶部；矮屏（小手机、横屏）放不下时在菜单里滚动，而不是伸出屏幕点不到 */
	max-height: calc(100dvh - 80px); overflow-y: auto; overscroll-behavior: contain;
}
/* 触屏上每项至少 44px 高，手指好点 */
@media (pointer: coarse) { .cc-menu button { min-height: 44px; } }
.cc-menu button {
	display: block; width: 100%; text-align: left; border: 0; background: transparent; color: inherit;
	font: inherit; padding: 8px 10px; border-radius: 8px; cursor: pointer;
}
.cc-menu button:hover, .cc-menu button:focus-visible { background: var(--dsw-alias-interactive-bg-hover, #eef1fb); outline: none; }
.cc-menu button[disabled] { opacity: .45; cursor: default; }
.cc-menu small { display: block; font-size: 12px; opacity: .65; }
/* 带图标的菜单项（模块）：图标在左，名字和说明在右 */
.cc-menu button.cc-menu-iconic { display: grid; grid-template-columns: 28px minmax(0, 1fr); column-gap: 10px; align-items: center; }
.cc-menu-iconic .cc-av { grid-row: 1 / 3; width: 28px; height: 28px; }
.cc-menu-sep { height: 1px; margin: 4px 6px; background: var(--dsw-alias-border-l3, #e6e8f0); }
/* 单选项（主题）：左边一列放对勾，选中的那项显示 */
.cc-menu button.cc-menu-radio { display: grid; grid-template-columns: 16px minmax(0, 1fr); column-gap: 8px; align-items: center; }
.cc-menu-radio .cc-check { grid-row: 1 / 3; opacity: 0; color: var(--cc-accent, #2F6BFF); }
.cc-menu-radio[aria-checked="true"] .cc-check { opacity: 1; }
/* 带子菜单的项（主题）：右边一个箭头，说明当前选的是哪个 */
.cc-menu button.cc-menu-sub { display: grid; grid-template-columns: minmax(0, 1fr) 14px; column-gap: 8px; align-items: center; }
.cc-menu-sub .cc-chevron { grid-column: 2; grid-row: 1 / 3; opacity: .55; }
.cc-header-more {
	display: inline-grid; place-items: center; padding: 0; border: 0; cursor: pointer;
	color: var(--dsw-alias-label-secondary, #5d6480);
}
.cc-header-more:focus-visible, .cc-pod-wrap:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 2px; }

/* 精简第三档：侧栏收起后完全隐藏（宽度归零且透明，不留白条、不遮挡左侧气泡），Pod 以悬浮圆钮停在左上，头部隐藏重复头像 */
/* 原生会话列表底部的渐隐条是不透明侧栏色，压在磨砂侧栏上成了一道白雾，用户栏看着像另一块 */
[data-slot="sidebar"] [class*="_scrollFade"] { display: none !important; }
[data-slot="sidebar"] > [class*="_collapsed"] { background: transparent !important; border: 0 !important; box-shadow: none !important; pointer-events: none; }
[data-sidebar-collapsed="true"][data-rightbar-collapsed="true"] { grid-template-columns: 0 minmax(0, 1fr) 0 !important; }
[data-sidebar-collapsed="true"] > :has(> [data-slot="sidebar"]),
[data-sidebar-collapsed="true"] [data-slot="sidebar"],
[data-sidebar-collapsed="true"] [data-slot="sidebar"] > * {
	width: 0 !important; min-width: 0 !important; max-width: 0 !important;
	padding-left: 0 !important; padding-right: 0 !important; margin-left: 0 !important; margin-right: 0 !important;
	background: transparent !important; border: 0 !important; box-shadow: none !important;
	overflow: visible !important;
}
[data-sidebar-collapsed="true"] > :has(> [data-slot="sidebar"]) { position: relative; z-index: 2; }
[data-sidebar-collapsed="true"] [class*="_header"]:has(> [data-slot="conversation.session.header"]) { min-height: 0 !important; padding-top: 8px !important; padding-bottom: 8px !important; }
[data-sidebar-collapsed="true"] [class*="_logoRow"]:has(.cc-brand-hit) { padding: 0 !important; height: auto !important; min-height: 0 !important; }
[data-sidebar-collapsed="true"] .cc-head { padding-left: 58px; }
[data-sidebar-collapsed="true"] .cc-head .cc-av { display: none; }
[data-sidebar-collapsed="true"] [data-slot="main"]:not(:has([data-chat-flow], [data-composer-card])) > * { padding-top: 64px !important; box-sizing: border-box; }
/* 手机宽度：正文用满全宽（右侧栏打开时不改，保留 dsh 原布局） */
@media (max-width: 767px) {
	/* dsh-email 的新邮件卡片钉在右下角（300×约 210px），手机上正好盖住输入框和发送键：挪到头部下方，左右各留 12px，图压矮，关闭钮放大到手指点得中 */
	.dshe-whale-root { top: 70px !important; bottom: auto !important; left: 12px !important; right: 12px !important; }
	.dshe-whale-card { width: auto !important; }
	.dshe-whale-img { height: 72px !important; }
	.dshe-whale-close { width: 32px !important; height: 32px !important; }
	/* 手机端让左侧气泡与右侧气泡保持对称的边缘距离（约 18px），并与占位气泡（...）、操作栏左沿对齐 */
	body { --dsh-chat-user-width: 100%; }
	[data-slot="main"] > :has([data-chat-flow]) { padding-left: 0 !important; padding-right: 0 !important; }
	[class*="_scroll"]:has(> [data-chat-flow]) { padding-left: 8px !important; padding-right: 8px !important; padding-inline: 8px !important; margin-left: 0 !important; margin-right: 0 !important; }
	[data-chat-flow] { max-width: none !important; width: 100% !important; margin: 0 !important; padding-left: 4px !important; padding-right: 4px !important; padding-inline: 4px !important; box-sizing: border-box !important; }
	[data-chat-flow] > *, [data-chat-flow-kind="assistant-step"], [data-chat-flow-kind="assistant-step"] > [data-slot], [data-chat-flow-kind="assistant-step"] > [data-slot] > * { margin-left: 0 !important; padding-left: 0 !important; }
	[data-chat-flow][data-cc-waiting]::after { margin-left: 6px !important; }
	[data-chat-flow-kind="turn-tail"], [data-chat-flow-kind="turn-tail"] > * { margin-left: 0 !important; padding-left: 6px !important; }
	[data-chat-flow-kind="user"] [class*="_userStack"] { max-width: 88% !important; padding-right: 6px !important; }
	${RESPONSE_MD} { padding: 4px 6px 8px 6px !important; }
	${RESPONSE_MD} > :not(hr) { max-width: 96%; backdrop-filter: blur(12px) saturate(140%); -webkit-backdrop-filter: blur(12px) saturate(140%); }
	${USER_BUBBLE} { backdrop-filter: blur(12px) saturate(145%); -webkit-backdrop-filter: blur(12px) saturate(145%); }
	/* 手机竖屏重新锚定 Glow 光斑尺寸，让三色微光在窄屏内清晰可见 */
	[data-slot="root"] > [class*="_frame"] {
		background-image:
			radial-gradient(380px 300px at 92% 8%, rgba(47, 107, 255, .17), transparent 72%),
			radial-gradient(340px 280px at 14% 88%, rgba(20, 163, 168, .15), transparent 72%),
			radial-gradient(280px 240px at 78% 52%, rgba(224, 122, 46, .12), transparent 72%);
	}
	body[data-ds-dark-theme] [data-slot="root"] > [class*="_frame"] {
		background-image:
			radial-gradient(400px 320px at 92% 8%, rgba(47, 107, 255, .25), transparent 70%),
			radial-gradient(360px 300px at 14% 88%, rgba(20, 163, 168, .20), transparent 72%),
			radial-gradient(300px 260px at 78% 52%, rgba(224, 122, 46, .16), transparent 70%);
	}
}

/* 输入框提示语只留一句「向 Pod 提问」；还没选工作区时保留原提示（那时点输入框是去选工作区） */
[data-composer-card]:not([class*="_cardWorkspaceTrigger"]) [data-composer-placeholder] { font-size: 0 !important; }
[data-composer-card]:not([class*="_cardWorkspaceTrigger"]) [data-composer-placeholder]::before { content: var(--cc-ask, "向 Pod 提问"); font-size: 15px; }

/* 新会话页只留吉祥物和输入框：去掉「探索未至之境 · 预览版」标题、工作区与模式选择（只有一个工作区；没选上时点输入框照样会弹出选择） */
[class*="_composerHero"] [class*="_titleGroup"],
[class*="_composerHero"] [class*="_heroWorkspaceRow"] { display: none !important; }

/* 开屏：刚打开页面时 dsh 先落在空白新会话，自动切回主会话前把它藏起来，中间只放一个呼吸的 Pod */
html[data-cc-booting] [class*="_composerHero"] { visibility: hidden; }
html[data-cc-booting] body::after {
	content: ""; position: fixed; inset: 0; margin: auto; width: 112px; height: 112px; z-index: 50; pointer-events: none;
	background: url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" fill="#4d6bfe"><circle cx="24" cy="37" r="18"/><circle cx="48" cy="17" r="8"/><circle cx="53" cy="39" r="4.5"/></svg>')}") center / contain no-repeat;
	animation: cc-boot 1.4s ease-in-out infinite;
}
@keyframes cc-boot { 50% { transform: scale(.88); opacity: .55; } }
[data-slot="sidebar"] > [class*="_collapsed"] [class*="_footArea"] { display: none !important; }
${NATIVE.railToggle} { background: transparent !important; pointer-events: none; }
${NATIVE.railToggle} > :not([class*="_railMark"]) { display: none !important; }
/* dsh 在悬停切换按钮时把 railMark 设为 display:none、改显示展开图标；Pod 在 railMark 里，必须一直显示，否则一悬停就消失、点不中 */
${NATIVE.railToggle} [class*="_railMark"] { display: inline-flex !important; }
.cc-header-more { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 34px; height: 34px; padding: 0; border-radius: 50%; background: transparent; color: var(--dsw-alias-label-secondary, #585663); transition: background .15s, color .15s, transform .2s, box-shadow .2s; }
.cc-header-more svg { width: 18px; height: 18px; display: block; flex: none; }
.cc-header-more:hover, .cc-header-more[aria-expanded="true"] { background: var(--dsw-alias-interactive-bg-hover, #eef1fb); color: var(--dsw-alias-label-primary, #141319); }
[class*="_collapsed"] .cc-pod-wrap, [data-sidebar-collapsed="true"] .cc-header-more {
	width: 44px; height: 44px; margin: -7px; border-radius: 50%; align-items: center; justify-content: center;
	color: #2F6BFF;
	background: linear-gradient(135deg, color-mix(in srgb, #2F6BFF 20%, rgba(255, 255, 255, .86)), color-mix(in srgb, #2F6BFF 10%, rgba(255, 255, 255, .68)));
	backdrop-filter: blur(14px) saturate(145%); -webkit-backdrop-filter: blur(14px) saturate(145%);
	border: 1px solid color-mix(in srgb, #2F6BFF 30%, transparent);
	box-shadow: 0 6px 16px -8px color-mix(in srgb, #2F6BFF 50%, transparent), 0 1px 0 rgba(255, 255, 255, .85) inset;
	transition: transform .2s cubic-bezier(.2, .8, .2, 1), box-shadow .2s;
}
/* 两颗圆钮离左右边缘都是 20px：Pod 在窄轨里居中（8px），所在容器居中排版，左边距每加 2px 只右移 1px */
[data-sidebar-collapsed="true"] .cc-pod-wrap, [class*="_collapsed"] .cc-pod-wrap { position: fixed; top: max(8px, env(safe-area-inset-top)); left: 14px; margin: 0; z-index: 25; }
[data-sidebar-collapsed="true"] .cc-header-more { margin: 0; }
[class*="_collapsed"] .cc-pod-wrap:hover, [data-sidebar-collapsed="true"] .cc-header-more:hover, [data-sidebar-collapsed="true"] .cc-header-more[aria-expanded="true"] {
	transform: translateY(-1px);
	box-shadow: 0 10px 22px -8px color-mix(in srgb, #2F6BFF 58%, transparent), 0 1px 0 rgba(255, 255, 255, .9) inset;
}
[class*="_collapsed"] .cc-pod-wrap:active, [data-sidebar-collapsed="true"] .cc-header-more:active { transform: scale(.96); }
[data-ds-dark-theme] .cc-header-more { color: #c7c9dc; }
[data-ds-dark-theme] .cc-header-more:hover, [data-ds-dark-theme] .cc-header-more[aria-expanded="true"] { color: #f4f2f8; }
[data-ds-dark-theme] [class*="_collapsed"] .cc-pod-wrap, [data-ds-dark-theme] [data-sidebar-collapsed="true"] .cc-header-more {
	color: #9eb0ff;
	background: linear-gradient(135deg, color-mix(in srgb, #8194ff 28%, rgba(20, 19, 25, .86)), color-mix(in srgb, #8194ff 14%, rgba(20, 19, 25, .74)));
	border-color: color-mix(in srgb, #8194ff 48%, transparent);
	box-shadow: 0 8px 20px -8px color-mix(in srgb, #8194ff 62%, transparent), 0 1px 0 rgba(244, 242, 248, .18) inset;
}

/* 输入框卡片更圆润；窄屏时卡片让出左侧给吉祥物；有气泡或附件时卡片上方让出停靠带 */
/* 单行输入框：把底部工具行拆开（display: contents），「+」、输入区、发送按钮排成一行；输入变多行时卡片自然长高 */
[data-composer-card] { position: relative !important; overflow: visible !important; border-radius: 28px !important; flex-direction: row !important; flex-wrap: wrap; align-items: flex-end; gap: 4px; padding: 8px 8px 8px 10px !important; min-height: 0 !important; }
[data-composer-card] > [class*="_row"] { display: contents !important; }
[data-composer-card] > [data-composer-overlay] { order: 0; flex-basis: 100%; }
[data-composer-card] [class*="_tools"] { order: 1; align-self: flex-end; min-height: 40px; align-items: center; }
[data-composer-card] > [data-input-scroll] { order: 2; flex: 1 1 0; min-width: 0; align-self: center; margin: 0 !important; }
[data-composer-card] [class*="_trailing"] { order: 3; align-self: flex-end; min-height: 40px; align-items: center; }

/* 输入框「+」指令弹窗：提高不透明度（0.95）防止底层对话消息透出重影，同时保留 Glow 磨砂质感与阴影 */
[data-composer-overlay] [role="listbox"],
[data-composer-overlay] [role="menu"],
[data-composer-overlay] [class*="_menu"],
[data-composer-overlay] [class*="_panel"],
[data-composer-overlay] [class*="_dialog"] {
	background: linear-gradient(145deg, rgba(47, 107, 255, .045), rgba(20, 163, 168, .03) 55%, rgba(224, 122, 46, .03)), rgba(250, 249, 246, .95) !important;
	backdrop-filter: blur(26px) saturate(150%) !important;
	-webkit-backdrop-filter: blur(26px) saturate(150%) !important;
	border: 1px solid rgba(47, 107, 255, .18) !important;
	border-radius: 16px !important;
	box-shadow: 0 18px 44px -14px rgba(20, 30, 80, .24), 0 0 22px -10px rgba(47, 107, 255, .18), 0 1px 0 rgba(255, 255, 255, .92) inset !important;
	z-index: 100 !important;
}
body[data-ds-dark-theme] [data-composer-overlay] [role="listbox"],
body[data-ds-dark-theme] [data-composer-overlay] [role="menu"],
body[data-ds-dark-theme] [data-composer-overlay] [class*="_menu"],
body[data-ds-dark-theme] [data-composer-overlay] [class*="_panel"],
body[data-ds-dark-theme] [data-composer-overlay] [class*="_dialog"] {
	background: linear-gradient(145deg, rgba(47, 107, 255, .12), rgba(20, 163, 168, .08) 55%, rgba(224, 122, 46, .06)), rgba(20, 19, 25, .95) !important;
	border: 1px solid rgba(129, 148, 255, .28) !important;
	box-shadow: 0 22px 52px -14px rgba(0, 0, 0, .72), 0 0 26px -10px rgba(47, 107, 255, .36), 0 1px 0 rgba(244, 242, 248, .12) inset !important;
}
/* dsh 的「+」菜单是外层 _surface._menu 套一层 role="menu" 的 _viewport，两层都命中上面的玻璃规则，叠成了双层框。只留最外层，里层透明 */
body [data-composer-overlay] [class*="_menu"] :is([role="listbox"], [role="menu"], [class*="_viewport"]) {
	background: transparent !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
	border: 0 !important; box-shadow: none !important;
}
/* 附件栏：在卡片里单独占最上面一行，卡片随之长高，不挤占右侧输入区的宽度。
   slot 外层带内联 display: contents，自身不成盒（定位、宽度都不生效），所以排版写在它里面的 rail 上：rail 直接成为卡片的 flex 项 */
[data-composer-card] [data-slot="conversation.input.attachments"] > [class*="_rail"] {
	order: 0; flex: 0 0 100%; min-width: 0; max-width: 100%; box-sizing: border-box; margin: 0 !important; padding: 2px 2px 2px 0 !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_rail"] {
	margin: 0 !important; background: transparent !important; border: 0 !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] {
	display: inline-flex !important; align-items: center !important; gap: 6px !important;
	height: 34px !important; min-height: 34px !important; max-width: 240px !important; width: auto !important;
	padding: 0 10px 0 8px !important; border-radius: 999px !important; corner-shape: round !important;
	background: linear-gradient(135deg, rgba(47, 107, 255, .10), rgba(20, 163, 168, .07)), rgba(255, 255, 255, .88) !important;
	backdrop-filter: blur(16px) saturate(150%); -webkit-backdrop-filter: blur(16px) saturate(150%);
	border: 1px solid rgba(47, 107, 255, .24) !important;
	box-shadow: 0 6px 18px -8px rgba(47, 107, 255, .32), 0 1px 0 rgba(255, 255, 255, .88) inset !important;
}
body[data-ds-dark-theme] [data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] {
	background: linear-gradient(135deg, rgba(47, 107, 255, .20), rgba(20, 163, 168, .12)), rgba(20, 19, 25, .88) !important;
	border-color: rgba(129, 148, 255, .34) !important;
	box-shadow: 0 8px 22px -10px rgba(47, 107, 255, .44), 0 1px 0 rgba(244, 242, 248, .12) inset !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_icon"] {
	width: 18px !important; height: 18px !important; min-width: 18px !important; flex: none !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_icon"] svg {
	width: 16px !important; height: 16px !important;
}
/* 上传中：dsh 的进度是卡片底部一条 2px 横线、转圈是 20px 粗边圆环，放进 34px 高的胶囊里就成了一道横穿名字的线和被裁掉的弧。
   改成胶囊内铺底的柔光进度（不定进度时来回扫过）和 14px 细环，文字与按钮浮在上面 */
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] { overflow: hidden; }
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] > [class*="_icon"],
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] > [class*="_body"] { position: relative; z-index: 1; }
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_progressTrack"] {
	position: absolute !important; inset: 0 !important; width: auto !important; height: auto !important;
	border-radius: inherit !important; background: transparent !important; z-index: 0; pointer-events: none;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_progressBar"] {
	border-radius: inherit !important;
	background: linear-gradient(90deg, rgba(47, 107, 255, 0), rgba(47, 107, 255, .16) 55%, rgba(20, 163, 168, .14)) !important;
}
body[data-ds-dark-theme] [data-composer-card] [data-slot="conversation.input.attachments"] [class*="_progressBar"] {
	background: linear-gradient(90deg, rgba(129, 148, 255, 0), rgba(129, 148, 255, .26) 55%, rgba(20, 163, 168, .2)) !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_spinner"] {
	width: 14px !important; height: 14px !important; box-sizing: border-box !important; border-width: 1.5px !important;
	border-color: rgba(47, 107, 255, .2) !important; border-top-color: #2F6BFF !important;
}
body[data-ds-dark-theme] [data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_spinner"] {
	border-color: rgba(129, 148, 255, .24) !important; border-top-color: #8194FF !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_body"] {
	display: inline-flex !important; flex-direction: row !important; align-items: center !important; gap: 6px !important; min-width: 0 !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_name"] {
	font-size: 12.5px !important; font-weight: 500 !important; line-height: 1.2 !important;
	max-width: 130px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_meta"] {
	font-size: 11px !important; line-height: 1 !important; opacity: .72; white-space: nowrap; flex: none;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_remove"] {
	position: relative !important; z-index: 1; transform: none !important; inset: auto !important;
	width: 18px !important; height: 18px !important; min-width: 18px !important; margin-left: 2px !important;
	border-radius: 50% !important; corner-shape: round !important; flex: none !important; opacity: .72;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_remove"]:hover {
	opacity: 1; background: rgba(20, 19, 25, .08) !important;
}
body[data-ds-dark-theme] [data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"] [class*="_remove"]:hover {
	background: rgba(244, 242, 248, .12) !important;
}
[data-composer-card] [data-slot="conversation.input.attachments"] [class*="_thumbnail"] {
	width: 34px !important; height: 34px !important; border-radius: 10px !important; corner-shape: round !important;
	border: 1px solid rgba(47, 107, 255, .24) !important;
	box-shadow: 0 6px 16px -8px rgba(47, 107, 255, .32) !important;
}
/* 已发送消息里的附件：dsh 原生是 240×64 的灰底卡片，和输入框里的 Glow 胶囊不是一套。
   文件统一成同款 34px 胶囊（各种格式只换图标和类型标签），图片缩略图换上同色描边和柔光阴影 */
[data-message-attachments] { gap: 6px !important; align-items: center !important; }
[data-message-attachments] [class*="_fileCard"] {
	flex: 0 1 auto !important; width: auto !important; max-width: 260px !important; min-width: 0 !important;
	height: 34px !important; min-height: 34px !important; padding: 0 12px 0 9px !important; gap: 6px !important;
	border-radius: 999px !important; corner-shape: round !important;
	background: linear-gradient(135deg, rgba(47, 107, 255, .10), rgba(20, 163, 168, .07)), rgba(255, 255, 255, .88) !important;
	backdrop-filter: blur(16px) saturate(150%); -webkit-backdrop-filter: blur(16px) saturate(150%);
	border: 1px solid rgba(47, 107, 255, .24) !important;
	box-shadow: 0 6px 18px -8px rgba(47, 107, 255, .32), 0 1px 0 rgba(255, 255, 255, .88) inset !important;
}
body[data-ds-dark-theme] [data-message-attachments] [class*="_fileCard"] {
	background: linear-gradient(135deg, rgba(47, 107, 255, .20), rgba(20, 163, 168, .12)), rgba(20, 19, 25, .88) !important;
	border-color: rgba(129, 148, 255, .34) !important;
	box-shadow: 0 8px 22px -10px rgba(47, 107, 255, .44), 0 1px 0 rgba(244, 242, 248, .12) inset !important;
}
[data-message-attachments] [class*="_fileIcon"] { width: 18px !important; height: 18px !important; min-width: 18px !important; flex: none !important; }
[data-message-attachments] [class*="_fileContent"] {
	flex-direction: row !important; align-items: center !important; gap: 6px !important; min-width: 0 !important;
}
/* 流水区有一条 [data-chat-flow] [data-chat-flow-kind] * { overflow: visible !important }，这里得比它更具体才能裁出省略号、圆角 */
[data-chat-flow] [data-message-attachments] [class*="_fileName"] {
	font-size: 12.5px !important; font-weight: 500 !important; line-height: 1.2 !important;
	flex: 0 1 auto; min-width: 0; max-width: 170px; overflow: hidden !important; text-overflow: ellipsis !important; white-space: nowrap !important;
}
[data-message-attachments] [class*="_fileMeta"] {
	font-size: 11px !important; line-height: 1 !important; opacity: .72; flex: none;
}
[data-message-attachments] button[data-variant] {
	border-radius: 16px !important; corner-shape: round !important;
	border: 1px solid rgba(47, 107, 255, .24) !important;
	box-shadow: 0 6px 18px -8px rgba(47, 107, 255, .32) !important;
}
[data-chat-flow] [data-message-attachments] button[data-variant] { overflow: hidden !important; }
[data-message-attachments] button[data-variant] img { border-radius: inherit; }
body[data-ds-dark-theme] [data-message-attachments] button[data-variant] {
	border-color: rgba(129, 148, 255, .34) !important;
	box-shadow: 0 8px 22px -10px rgba(47, 107, 255, .44) !important;
}
/* 单行时「+」、文字、发送三者落在同一条中线上：输入区固定 40px、上下内边距对称（原生新会话页是 52px、只有上边距，文字会偏上），提示语跟着对齐；两颗按钮同为 36px */
[data-composer-card] [data-composer-input] { min-height: 40px !important; padding-top: 7.5px !important; padding-bottom: 7.5px !important; }
[data-composer-card] [data-composer-placeholder] { top: 7.5px !important; }
[data-composer-card] [class*="_add"], [data-composer-card] [class*="_primary"] { width: 36px !important; height: 36px !important; min-width: 36px !important; padding: 0 !important; }
/* 原生发送键常态上移 2px，和「+」差一截；改成平放，按下时缩一下 */
[data-composer-card] [class*="_primary"] { transform: none !important; transition: transform .15s; }
[data-composer-card] [class*="_primary"]:active { transform: scale(.94) !important; }
/* dsh 全站用超椭圆圆角（corner-shape: superellipse），正圆和胶囊都会显得发方；输入框、按钮、气泡、头像改回真正的圆 */
[data-composer-card], [data-composer-card] button, .cc-pod-wrap, .cc-header-more, .cc-av, .cc-mod,
${USER_BUBBLE},
${RESPONSE_MD} > *, ${RESPONSE_MD}::after { corner-shape: round !important; }
/* 只配了一个模型，选择器在单行里只占地方 */
[data-slot="conversation.input.model"], [data-slot="conversation.input.model.label"] { display: none !important; }

/* 气泡配色（Glow 磨砂玻璃 + 边缘微光）：用户消息带钴蓝-青色光晕，Pod 回复为通透磨砂卡片带橙/青环境余晖 */
:root { --cc-accent: #2F6BFF; }
[data-ds-dark-theme] { --cc-accent: #8194ff; }
${USER_BUBBLE} {
	background: linear-gradient(135deg, rgba(47, 107, 255, .14), rgba(20, 163, 168, .10)), rgba(255, 255, 255, .66) !important;
	backdrop-filter: blur(18px) saturate(150%);
	-webkit-backdrop-filter: blur(18px) saturate(150%);
	border: 1px solid rgba(47, 107, 255, .24) !important;
	box-shadow: 0 10px 26px -14px rgba(47, 107, 255, .36), 0 1px 0 rgba(255, 255, 255, .82) inset !important;
	color: var(--dsw-alias-label-primary, #141319) !important;
	border-radius: 22px 22px 8px 22px !important; padding: 11px 18px !important;
	transition: box-shadow .22s ease, border-color .22s ease !important;
}
[data-ds-dark-theme] ${USER_BUBBLE} {
	background: linear-gradient(135deg, rgba(47, 107, 255, .26), rgba(20, 163, 168, .16)), rgba(20, 19, 25, .70) !important;
	border-color: rgba(129, 148, 255, .32) !important;
	box-shadow: 0 12px 30px -14px rgba(47, 107, 255, .48), 0 0 18px -8px rgba(20, 163, 168, .28), 0 1px 0 rgba(244, 242, 248, .14) inset !important;
}
/* 最终回复按段拆成多个气泡：每段（段落、标题、列表、代码、引用、表格）各占一个，像连发的几条消息；放开各层裁切，防止左侧阴影与操作按钮被切 */
[data-chat-flow], [data-chat-flow] [data-chat-flow-kind], [data-chat-flow] [data-chat-flow-kind] *, [data-actions-reveal], ${RESPONSE_MD} { overflow: visible !important; contain: none !important; }
[data-chat-flow-kind="user"] [class*="_userStack"] { padding-right: 4px; }
${RESPONSE_MD} { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 4px 10px 8px; box-sizing: border-box; overflow: visible !important; }
${RESPONSE_MD} > :not(hr) {
	width: fit-content; max-width: min(100%, 760px); min-width: 0; box-sizing: border-box; margin: 0 !important;
	background: linear-gradient(135deg, rgba(20, 163, 168, .12), rgba(224, 122, 46, .09)), rgba(255, 255, 255, .70);
	backdrop-filter: blur(18px) saturate(150%);
	-webkit-backdrop-filter: blur(18px) saturate(150%);
	border: 1px solid rgba(20, 163, 168, .24);
	box-shadow: 0 10px 26px -14px rgba(20, 163, 168, .32), 0 0 18px -10px rgba(224, 122, 46, .20), 0 1px 0 rgba(255, 255, 255, .86) inset;
	border-radius: 20px 20px 20px 6px; padding: 10px 16px; overflow-x: auto !important;
	transition: border-color .22s ease, box-shadow .22s ease;
}
[data-ds-dark-theme] ${RESPONSE_MD} > :not(hr) {
	background: linear-gradient(135deg, rgba(20, 163, 168, .22), rgba(224, 122, 46, .16)), rgba(20, 19, 25, .70);
	border-color: rgba(20, 163, 168, .34);
	box-shadow: 0 12px 30px -14px rgba(20, 163, 168, .38), 0 0 22px -8px rgba(224, 122, 46, .26), 0 1px 0 rgba(244, 242, 248, .14) inset;
}
${RESPONSE_MD} > :not(hr):hover {
	border-color: rgba(20, 163, 168, .34);
}
[data-ds-dark-theme] ${RESPONSE_MD} > :not(hr):hover {
	border-color: rgba(20, 163, 168, .48);
	box-shadow: 0 14px 34px -14px rgba(20, 163, 168, .46), 0 0 26px -8px rgba(224, 122, 46, .32), 0 1px 0 rgba(244, 242, 248, .18) inset;
}
${RESPONSE_MD} > :is(ul, ol) { padding-left: 38px !important; }
${RESPONSE_MD} > :is(h1, h2, h3, h4, h5, h6) { font-size: 1em !important; line-height: inherit !important; }
${RESPONSE_MD} > hr { display: none; }
${REVEAL_HIDE_RULES}
/* 新气泡从 0 高度长出来（连同内边距、间隙），已有的消息被平滑顶上去，而不是瞬间跳一下。interpolate-size 让 height 能从 0 过渡到 auto（Chrome / Edge 129+；不认的浏览器只是少了高度过渡） */
:root { interpolate-size: allow-keywords; }
${RESPONSE_MD}[data-cc-revealing] > * { animation: cc-bubble-grow 360ms cubic-bezier(.2, .8, .2, 1) both; overflow: hidden; }
/* 还在显示「正在输入」占位时，段落里自己的那个省略号不再画，免得两个叠在一起 */
[data-chat-flow][data-cc-waiting="on"] ${RESPONSE_MD}[data-cc-typing]::after { display: none; }
${RESPONSE_MD}[data-cc-typing]::after {
	content: ""; width: 46px; height: 34px; border-radius: 20px 20px 20px 6px;
	backdrop-filter: blur(18px) saturate(150%);
	-webkit-backdrop-filter: blur(18px) saturate(150%);
	border: 1px solid rgba(20, 163, 168, .24);
	box-shadow: 0 10px 26px -14px rgba(20, 163, 168, .32), 0 0 18px -10px rgba(224, 122, 46, .20), 0 1px 0 rgba(255, 255, 255, .86) inset;
	background:
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 12px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 20px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 28px 50% / 7px 7px no-repeat,
		linear-gradient(135deg, rgba(20, 163, 168, .12), rgba(224, 122, 46, .09)),
		rgba(255, 255, 255, .70);
	animation: cc-typing 1s ease-in-out infinite;
}
[data-ds-dark-theme] ${RESPONSE_MD}[data-cc-typing]::after {
	border-color: rgba(20, 163, 168, .34);
	box-shadow: 0 12px 30px -14px rgba(20, 163, 168, .38), 0 0 22px -8px rgba(224, 122, 46, .26), 0 1px 0 rgba(244, 242, 248, .14) inset;
	background:
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 12px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 20px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 28px 50% / 7px 7px no-repeat,
		linear-gradient(135deg, rgba(20, 163, 168, .22), rgba(224, 122, 46, .16)),
		rgba(20, 19, 25, .70);
}
@keyframes cc-bubble-in { from { opacity: 0; transform: translateY(6px) scale(.97); transform-origin: 0 100%; } }
@keyframes cc-bubble-grow { from { opacity: 0; height: 0; padding-top: 0; padding-bottom: 0; margin-top: -8px; transform: translateY(10px) scale(.96); transform-origin: 0 100%; } }
/* 你自己发的新消息：同样从 0 高度长出来 */
[data-chat-flow-kind="user"][data-cc-enter] { animation: cc-item-grow 360ms cubic-bezier(.2, .8, .2, 1) both; overflow: hidden; }
@keyframes cc-item-grow { from { opacity: 0; height: 0; margin-top: 0; transform: translateY(12px) scale(.98); transform-origin: 100% 100%; } }
@keyframes cc-typing { 50% { opacity: .45; } }

/* 侧栏：Pod 主会话 + 模块列表（代替原生的工作区树） */
.cc-mods { display: flex; flex-direction: column; gap: 2px; padding: 4px 0 8px; }
.cc-mods-group { font-size: 11.5px; letter-spacing: .06em; color: var(--dsw-alias-label-tertiary, #9096a4); padding: 12px 10px 4px; }
.cc-mods-empty { font-size: 12.5px; line-height: 1.5; color: var(--dsw-alias-label-tertiary, #9096a4); padding: 4px 10px; }
.cc-mod {
	display: grid; grid-template-columns: 40px minmax(0, 1fr) auto; grid-template-rows: auto auto; column-gap: 10px; align-items: center;
	width: 100%; padding: 8px 10px; border: 0; border-radius: 12px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
	transition: background .15s;
}
.cc-mod:hover { background: var(--dsw-alias-interactive-bg-hover, #eef0f4); }
.cc-mod[aria-current="true"] { background: var(--dsw-alias-interactive-bg-active, #e8ebf3); }
.cc-mod:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 1px; }
.cc-mod .cc-av { grid-row: 1 / 3; }
.cc-mod-name { font-weight: 600; font-size: 14.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-mod-time { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #9096a4); }
.cc-mod-sub { grid-column: 2 / 4; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #5d6480); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-mod-sub[data-running] { color: var(--cc-ok); }
.cc-av {
	position: relative; display: inline-grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; flex: none;
	color: var(--cc-ring, #2F6BFF);
	background: linear-gradient(135deg, color-mix(in srgb, var(--cc-ring, #2F6BFF) 20%, rgba(255, 255, 255, .86)), color-mix(in srgb, var(--cc-ring, #2F6BFF) 10%, rgba(255, 255, 255, .68)));
	backdrop-filter: blur(12px) saturate(145%); -webkit-backdrop-filter: blur(12px) saturate(145%);
	border: 1px solid color-mix(in srgb, var(--cc-ring, #2F6BFF) 30%, transparent);
	box-shadow: 0 6px 16px -8px color-mix(in srgb, var(--cc-ring, #2F6BFF) 50%, transparent), 0 1px 0 rgba(255, 255, 255, .85) inset;
}
[data-ds-dark-theme] .cc-av {
	color: color-mix(in srgb, var(--cc-ring, #8194ff) 58%, #ffffff);
	background: linear-gradient(135deg, color-mix(in srgb, var(--cc-ring, #8194ff) 38%, rgba(36, 35, 48, .82)), color-mix(in srgb, var(--cc-ring, #8194ff) 18%, rgba(20, 19, 25, .72)));
	border-color: color-mix(in srgb, var(--cc-ring, #8194ff) 56%, rgba(255, 255, 255, .20));
	box-shadow: 0 8px 20px -8px color-mix(in srgb, var(--cc-ring, #8194ff) 72%, transparent), 0 1px 0 rgba(255, 255, 255, .24) inset;
}
.cc-av svg { width: 62%; height: 62%; fill: currentColor; overflow: visible; filter: drop-shadow(0 2px 5px color-mix(in srgb, currentColor 32%, transparent)); }
/* 主会话头像：恢复扁平图标，深色主题保持高饱和亮蓝色不发灰 */
.cc-av.cc-av-pod { --cc-ring: #2F6BFF; }
.cc-av.cc-av-pod .cc-pod { color: inherit; }
[data-ds-dark-theme] .cc-av.cc-av-pod {
	--cc-ring: #5e8fff;
	color: #6ea0ff;
	background: linear-gradient(135deg, rgba(47, 107, 255, .38), rgba(24, 34, 68, .76));
	border-color: rgba(110, 160, 255, .52);
	box-shadow: 0 8px 20px -8px rgba(47, 107, 255, .68), 0 1px 0 rgba(180, 208, 255, .26) inset;
}
[data-ds-dark-theme] .cc-av.cc-av-pod .cc-pod {
	color: #6ea0ff;
	filter: drop-shadow(0 2px 8px rgba(77, 138, 255, .45));
}
/* 运行中：头像外一圈涟漪，颜色跟头像主色（--cc-ring） */
.cc-av[data-running]::after {
	content: ""; position: absolute; inset: -3px; border-radius: 50%; corner-shape: round; pointer-events: none;
	border: 2px solid var(--cc-ring, #4d6bfe); opacity: 0; animation: cc-ring 2.6s ease-out infinite;
}
@keyframes cc-ring { 0% { transform: scale(.92); opacity: .5; } 100% { transform: scale(1.2); opacity: 0; } }
/* 模块在跑：小圆来回摆（大圆不再呼吸）。循环动画只留在侧栏：会话头部、左上品牌的字形都不循环 */
.cc-av svg * { transform-box: view-box; }
.cc-av[data-running] .cc-av-sats { animation: cc-pod-orbit 2.6s cubic-bezier(.45, 0, .55, 1) infinite alternate; }
.cc-head .cc-av *, .cc-brand-mark .cc-pod[data-cc-state="thinking"] * { animation: none !important; }
.cc-head .cc-av::after { display: none; }
/* 品牌名「DSH Pods」：DSH 用 DeepSeek 品牌蓝 #4d6bfe */
.cc-brand-pre { color: #2F6BFF; margin-right: .26em; }
/* 「DSH Pods」往下挪一点，对齐左边大圆的中心（字形的大圆在格子偏下的位置） */
.cc-brand-name { position: relative; top: .16em; }
[data-ds-dark-theme] .cc-brand-pre { color: #6ea0ff; }

/* 侧栏搜索框：Glow 磨砂玻璃胶囊，聚焦时亮起微光描边 */
.cc-search {
	display: flex; align-items: center; gap: 8px; height: 38px; margin: 0 2px 6px; padding: 0 12px; border-radius: 12px; corner-shape: round;
	background: rgba(255, 255, 255, .62); border: 1px solid rgba(20, 19, 25, .08);
	backdrop-filter: blur(14px) saturate(140%); -webkit-backdrop-filter: blur(14px) saturate(140%);
	box-shadow: 0 4px 12px -8px rgba(20, 30, 80, .14), 0 1px 0 rgba(255, 255, 255, .85) inset;
	color: var(--dsw-alias-label-tertiary, #9096a4); transition: border-color .2s, box-shadow .2s, background .2s;
}
.cc-search:focus-within {
	background: rgba(255, 255, 255, .82); border-color: rgba(47, 107, 255, .42);
	box-shadow: 0 0 0 2px rgba(47, 107, 255, .14), 0 6px 18px -8px rgba(47, 107, 255, .36);
}
[data-ds-dark-theme] .cc-search {
	background: rgba(20, 19, 25, .64); border-color: rgba(244, 242, 248, .11);
	box-shadow: 0 6px 16px -10px rgba(0, 0, 0, .55), 0 1px 0 rgba(244, 242, 248, .08) inset;
}
[data-ds-dark-theme] .cc-search:focus-within {
	background: rgba(26, 25, 34, .82); border-color: rgba(129, 148, 255, .52);
	box-shadow: 0 0 0 2px rgba(129, 148, 255, .18), 0 8px 22px -8px rgba(47, 107, 255, .48);
}
.cc-search input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; font: inherit; font-size: 13.5px; color: var(--dsw-alias-label-primary, #15181f); }
.cc-search input::placeholder { color: var(--dsw-alias-label-tertiary, #9096a4); }
.cc-search input::-webkit-search-cancel-button { display: none; }
.cc-av.cc-av-mem { background: var(--dsw-alias-interactive-bg-hover, #eef0f4); color: var(--dsw-alias-label-secondary, #5d6480); }
.cc-av.cc-av-mem svg { fill: none; }
/* 左下角：头像、用户名、主题切换（固定低一档高度，避免首次进入时由高到低跳变） */
.cc-foot { flex: 1; min-width: 0; box-sizing: border-box; display: flex; align-items: center; gap: 10px; height: 64px; padding: 6px 0 0 12px; border-top: 1px solid rgba(20, 19, 25, .08); font-size: 16px; }
[data-ds-dark-theme] .cc-foot { border-top-color: rgba(244, 242, 248, .09); }
.cc-me-av {
	display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; corner-shape: round; flex: none;
	background: linear-gradient(135deg, rgba(47, 107, 255, .14), rgba(20, 163, 168, .10)), rgba(255, 255, 255, .68);
	border: 1px solid rgba(47, 107, 255, .20); color: #2F6BFF;
	box-shadow: 0 4px 12px -8px rgba(47, 107, 255, .30), 0 1px 0 rgba(255, 255, 255, .80) inset;
	font-size: 14px; font-weight: 600;
}
[data-ds-dark-theme] .cc-me-av {
	background: linear-gradient(135deg, rgba(47, 107, 255, .26), rgba(20, 163, 168, .16)), rgba(20, 19, 25, .74);
	border-color: rgba(129, 148, 255, .32); color: #8ab4ff;
	box-shadow: 0 6px 14px -8px rgba(47, 107, 255, .44), 0 1px 0 rgba(244, 242, 248, .12) inset;
}
.cc-me-name { font-size: 17px; margin-right: auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
/* 头像 + 名字是账号菜单的入口：悬停和展开时和主题按钮同一套玻璃高亮 */
.cc-me-btn {
	display: flex; align-items: center; gap: 10px; flex: 1; min-width: 0; margin: 0 4px 0 -4px; padding: 4px 10px 4px 4px;
	border: 1px solid transparent; border-radius: 999px; corner-shape: round; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;
	transition: background .18s ease, border-color .18s ease, box-shadow .18s ease;
}
.cc-me-btn:hover, .cc-me-btn[aria-expanded="true"] { background: rgba(255, 255, 255, .62); border-color: rgba(47, 107, 255, .16); box-shadow: 0 2px 8px -4px rgba(47, 107, 255, .24); }
[data-ds-dark-theme] .cc-me-btn:hover, [data-ds-dark-theme] .cc-me-btn[aria-expanded="true"] { background: rgba(255, 255, 255, .08); border-color: rgba(129, 148, 255, .24); box-shadow: 0 2px 10px -4px rgba(129, 148, 255, .32); }
.cc-me-btn:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 2px; }
/* 左下角头像菜单：字小一号、行距紧一点 */
.cc-menu-compact { min-width: 188px; padding: 5px; font-size: 13px; line-height: 1.35; }
.cc-menu-compact button { padding: 6px 9px; }
.cc-menu-compact small { font-size: 11px; }
.cc-menu-compact .cc-menu-sep { margin: 4px 6px; }
/* 账本 / 记忆只读查看 */
/* 卡片顶端固定（不随内容高度居中），切换日期/记忆时位置不跳 */
.cc-reader-mask { position: fixed; inset: 0; z-index: 1001; display: grid; justify-items: center; align-items: start; padding: 25dvh 24px 24px; background: rgba(15, 20, 40, .18); animation: cc-rise .2s ease-out; }
.cc-reader {
	display: flex; flex-direction: column; width: min(720px, 100%); max-height: min(calc(75dvh - 24px), 820px); border-radius: 16px; overflow: hidden;
	background: rgba(255, 255, 255, .82); backdrop-filter: blur(22px) saturate(1.4); -webkit-backdrop-filter: blur(22px) saturate(1.4);
	border: .5px solid rgba(47, 107, 255, .16); box-shadow: 0 24px 60px -24px rgba(20, 30, 80, .45); color: var(--dsw-alias-label-primary, #1b2240);
}
[data-ds-dark-theme] .cc-reader { background: rgba(30, 32, 44, .82); border-color: rgba(129, 148, 255, .22); color: var(--dsw-alias-label-primary, #f9fafb); }
.cc-reader header { display: grid; grid-template-columns: minmax(0, 1fr) auto; column-gap: 8px; align-items: center; padding: 12px 12px 10px 18px; border-bottom: .5px solid var(--dsw-alias-border-l2, #0000001a); }
.cc-reader header b { font-size: 14px; font-weight: 600; }
.cc-reader header small { grid-row: 2; font-size: 11px; opacity: .6; }
.cc-reader header { grid-template-columns: minmax(0, 1fr) auto auto; }
.cc-reader-close { grid-row: 1 / 3; grid-column: 3; width: 30px !important; height: 30px !important; font-size: 18px; }
.cc-reader-nav { grid-row: 1 / 3; grid-column: 2; display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: 999px; background: rgba(47, 107, 255, .06); border: .5px solid rgba(47, 107, 255, .14); font-size: 11px; font-variant-numeric: tabular-nums; }
.cc-reader-nav span { min-width: 38px; text-align: center; opacity: .7; }
.cc-reader-step { display: grid; place-items: center; width: 26px; height: 26px; padding: 0 0 2px; border: 0; border-radius: 50%; background: transparent; color: inherit; font-size: 17px; line-height: 1; cursor: pointer; transition: background .15s; }
.cc-reader-step:hover:not([disabled]) { background: rgba(255, 255, 255, .8); box-shadow: 0 2px 8px -4px rgba(47, 107, 255, .3); }
.cc-reader-step:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 1px; }
.cc-reader-step[disabled] { opacity: .3; cursor: default; }
[data-ds-dark-theme] .cc-reader-nav { background: rgba(129, 148, 255, .1); border-color: rgba(129, 148, 255, .22); }
[data-ds-dark-theme] .cc-reader-step:hover:not([disabled]) { background: rgba(255, 255, 255, .1); box-shadow: none; }
html[data-cc-skin="classic"] .cc-reader-nav { background: #2631480a; border-color: #0000001a; }
html[data-cc-skin="classic"] .cc-reader-step:hover:not([disabled]) { background: #2631481a; box-shadow: none; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-reader-nav { background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .12); }
.cc-reader-body { overflow: auto; overscroll-behavior: contain; }
/* 阅读页里的 Markdown */
.cc-md { padding: 12px 20px 20px; font-size: 13px; line-height: 1.65; word-break: break-word; user-select: text; }
.cc-md > :first-child { margin-top: 0; }
.cc-md h1, .cc-md h2, .cc-md h3, .cc-md h4, .cc-md h5, .cc-md h6 { margin: 1.1em 0 .45em; line-height: 1.35; font-weight: 600; }
.cc-md h1 { font-size: 18px; } .cc-md h2 { font-size: 16px; } .cc-md h3 { font-size: 14px; } .cc-md h4, .cc-md h5, .cc-md h6 { font-size: 13px; }
.cc-md p { margin: .5em 0; white-space: pre-line; }
.cc-md ul, .cc-md ol { margin: .5em 0; padding-left: 1.4em; }
.cc-md li { margin: .22em 0; }
.cc-md li.cc-md-task { list-style: none; margin-left: -1.2em; }
.cc-md-check { display: inline-grid; place-items: center; width: 13px; height: 13px; margin-right: 6px; vertical-align: -2px; border-radius: 4px; border: 1px solid currentColor; font-size: 10px; opacity: .7; }
.cc-md code { padding: .1em .35em; border-radius: 5px; background: rgba(47, 107, 255, .08); font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.cc-md pre { margin: .6em 0; padding: 10px 12px; border-radius: 10px; background: rgba(47, 107, 255, .06); overflow-x: auto; }
.cc-md pre code { padding: 0; background: none; white-space: pre; }
.cc-md blockquote { margin: .6em 0; padding: .1em .9em; border-left: 3px solid rgba(47, 107, 255, .35); opacity: .85; }
.cc-md hr { margin: 1em 0; border: 0; border-top: .5px solid var(--dsw-alias-border-l2, #0000001a); }
.cc-md a { color: #3d63f5; text-decoration: none; } .cc-md a:hover { text-decoration: underline; }
.cc-md-table { overflow-x: auto; margin: .6em 0; }
.cc-md table { border-collapse: collapse; font-size: 12px; }
.cc-md th, .cc-md td { padding: 5px 10px; border: .5px solid var(--dsw-alias-border-l2, #0000001a); text-align: left; vertical-align: top; }
.cc-md th { font-weight: 600; background: rgba(47, 107, 255, .05); }
[data-ds-dark-theme] .cc-md code, [data-ds-dark-theme] .cc-md pre { background: rgba(255, 255, 255, .07); }
[data-ds-dark-theme] .cc-md th { background: rgba(255, 255, 255, .05); }
[data-ds-dark-theme] .cc-md a { color: #8fa6ff; }
html[data-cc-skin="classic"] .cc-md code, html[data-cc-skin="classic"] .cc-md pre { background: #f3f4f6; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-md code, html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-md pre { background: rgba(255, 255, 255, .07); }
.cc-reader-note { margin: 0; padding: 18px; font-size: 13px; opacity: .65; }
/* 搜索账本和记忆：沿用阅读页卡片，头部换成搜索框 + 范围切换 */
.cc-find header { grid-template-columns: minmax(0, 1fr) auto auto; padding: 10px 10px 10px 12px; }
.cc-find .cc-find-input { grid-row: 1; grid-column: 1; margin: 0; height: 36px; }
.cc-find-scopes { grid-row: 1; grid-column: 2; display: flex; gap: 2px; padding: 2px; border-radius: 999px; background: rgba(47, 107, 255, .06); border: .5px solid rgba(47, 107, 255, .14); }
.cc-find-scopes button { padding: 4px 10px; border: 0; border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 12px; opacity: .7; cursor: pointer; transition: background .15s, opacity .15s; }
.cc-find-scopes button:hover { opacity: 1; }
.cc-find-scopes button[aria-checked="true"] { opacity: 1; background: rgba(255, 255, 255, .9); box-shadow: 0 2px 8px -4px rgba(47, 107, 255, .35); color: var(--cc-accent, #2F6BFF); font-weight: 600; }
.cc-find-scopes button:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 1px; }
.cc-find .cc-reader-close { grid-row: 1; }
.cc-find-sum { margin: 0; padding: 10px 18px 4px; font-size: 12px; opacity: .6; }
.cc-find-list { list-style: none; margin: 0; padding: 4px 8px 12px; }
.cc-find-hit { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; column-gap: 8px; align-items: baseline; width: 100%; padding: 9px 10px; border: 0; border-radius: 10px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: background .15s; }
.cc-find-hit:hover, .cc-find-hit:focus-visible { background: var(--dsw-alias-interactive-bg-hover, #eef1fb); outline: none; }
.cc-find-hit b { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-find-hit small { font-size: 11px; opacity: .55; white-space: nowrap; }
.cc-find-hit p { grid-column: 2 / 4; margin: 3px 0 0; font-size: 12px; line-height: 1.5; opacity: .78; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-find-tag { padding: 1px 6px; border-radius: 6px; font-size: 10.5px; background: rgba(47, 107, 255, .1); color: var(--cc-accent, #2F6BFF); }
.cc-find-tag[data-kind="memory"] { background: rgba(124, 92, 255, .12); color: #7c5cff; }
.cc-find mark { padding: 0 1px; border-radius: 3px; background: rgba(255, 196, 0, .38); color: inherit; }
::highlight(cc-find) { background: rgba(255, 196, 0, .42); color: inherit; }
[data-ds-dark-theme] .cc-find-scopes { background: rgba(129, 148, 255, .1); border-color: rgba(129, 148, 255, .22); }
[data-ds-dark-theme] .cc-find-scopes button[aria-checked="true"] { background: rgba(255, 255, 255, .12); box-shadow: none; color: #a9b8ff; }
[data-ds-dark-theme] .cc-find-tag { background: rgba(129, 148, 255, .16); color: #a9b8ff; }
[data-ds-dark-theme] .cc-find-tag[data-kind="memory"] { background: rgba(176, 150, 255, .16); color: #c3b2ff; }
[data-ds-dark-theme] .cc-find mark { background: rgba(255, 196, 0, .3); }
html[data-cc-skin="classic"] .cc-find-scopes { background: #2631480a; border-color: #0000001a; }
html[data-cc-skin="classic"] .cc-find-scopes button[aria-checked="true"] { background: #fff; box-shadow: 0 1px 2px rgba(0, 0, 0, .08); }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-find-scopes { background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .12); }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-find-scopes button[aria-checked="true"] { background: rgba(255, 255, 255, .12); }
@media (max-width: 560px) { .cc-find header { grid-template-columns: minmax(0, 1fr) auto; row-gap: 8px; } .cc-find-scopes { grid-row: 2; grid-column: 1 / 3; justify-self: start; } .cc-find .cc-reader-close { grid-column: 2; } }
/* 记忆工作台（预算条、编辑、Git 演化 Diff）与 Pod 控制台 */
.cc-reader.cc-reader-wide, .cc-console { width: min(860px, 100%); max-height: min(calc(84dvh - 24px), 880px); }
.cc-reader-mask.cc-mask-top { padding-top: 8dvh; }
.cc-wb-bar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 18px; border-bottom: .5px solid var(--dsw-alias-border-l2, #0000001a); font-size: 12px; background: rgba(47, 107, 255, .035); }
[data-ds-dark-theme] .cc-wb-bar { background: rgba(129, 148, 255, .06); }
.cc-budget { flex: 1 1 240px; min-width: 0; display: grid; gap: 4px; }
.cc-budget-head { display: flex; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.cc-budget-head b { font-weight: 600; font-variant-numeric: tabular-nums; }
.cc-budget-track { height: 6px; border-radius: 999px; background: rgba(47, 107, 255, .12); overflow: hidden; }
.cc-budget-fill { height: 100%; border-radius: 999px; background: #2f6bff; transition: width .2s ease; }
.cc-budget[data-tone="warn"] .cc-budget-fill { background: #e59a00; }
.cc-budget[data-tone="over"] .cc-budget-fill { background: #e04646; }
.cc-budget-note { font-size: 11px; opacity: .72; }
.cc-wb-tabs { display: inline-flex; gap: 2px; padding: 2px; border-radius: 999px; background: rgba(47, 107, 255, .07); border: .5px solid rgba(47, 107, 255, .14); }
.cc-wb-tabs button { padding: 4px 11px; border: 0; border-radius: 999px; background: transparent; color: inherit; font: inherit; font-size: 12px; opacity: .74; cursor: pointer; transition: background .15s, opacity .15s; }
.cc-wb-tabs button:hover { opacity: 1; }
.cc-wb-tabs button[aria-selected="true"] { opacity: 1; background: rgba(255, 255, 255, .92); color: var(--cc-accent, #2F6BFF); font-weight: 600; box-shadow: 0 2px 8px -4px rgba(47, 107, 255, .35); }
[data-ds-dark-theme] .cc-wb-tabs { background: rgba(129, 148, 255, .1); border-color: rgba(129, 148, 255, .22); }
[data-ds-dark-theme] .cc-wb-tabs button[aria-selected="true"] { background: rgba(255, 255, 255, .14); color: #a9b8ff; box-shadow: none; }
.cc-wb-btn { padding: 5px 12px; border-radius: 8px; border: .5px solid var(--dsw-alias-border-l2, #00000020); background: rgba(255, 255, 255, .75); color: inherit; font: inherit; font-size: 12px; cursor: pointer; transition: background .15s, border-color .15s; }
.cc-wb-btn:hover:not([disabled]) { background: rgba(47, 107, 255, .1); border-color: rgba(47, 107, 255, .35); }
.cc-wb-btn[disabled] { opacity: .45; cursor: default; }
.cc-wb-btn-primary { background: #2f6bff; border-color: #2f6bff; color: #fff; font-weight: 500; }
.cc-wb-btn-primary:hover:not([disabled]) { background: #2459db; border-color: #2459db; }
.cc-wb-btn-danger { border-color: rgba(224, 70, 70, .45); color: #d63636; }
.cc-wb-btn-danger:hover:not([disabled]) { background: rgba(224, 70, 70, .12); }
[data-ds-dark-theme] .cc-wb-btn { background: rgba(255, 255, 255, .08); border-color: rgba(255, 255, 255, .16); }
[data-ds-dark-theme] .cc-wb-btn-primary { background: #4c7dff; border-color: #4c7dff; color: #fff; }
[data-ds-dark-theme] .cc-wb-btn-danger { color: #ff8585; border-color: rgba(255, 133, 133, .45); }
.cc-wb-banner { margin: 10px 18px 0; padding: 8px 12px; border-radius: 10px; font-size: 12px; line-height: 1.5; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; background: rgba(47, 107, 255, .08); border: .5px solid rgba(47, 107, 255, .2); }
.cc-wb-banner[data-tone="warn"] { background: rgba(229, 154, 0, .12); border-color: rgba(229, 154, 0, .35); }
.cc-wb-banner[data-tone="error"], .cc-wb-banner[data-tone="critical"] { background: rgba(224, 70, 70, .12); border-color: rgba(224, 70, 70, .35); }
.cc-wb-banner[data-tone="ok"] { background: rgba(22, 163, 74, .11); border-color: rgba(22, 163, 74, .3); }
.cc-wb-editor { padding: 12px 18px 18px; display: grid; gap: 10px; }
.cc-wb-textarea { width: 100%; min-height: 320px; padding: 12px; border-radius: 10px; border: .5px solid var(--dsw-alias-border-l2, #00000022); background: rgba(255, 255, 255, .7); color: inherit; font: 12.5px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; box-sizing: border-box; }
[data-ds-dark-theme] .cc-wb-textarea { background: rgba(15, 18, 28, .65); border-color: rgba(255, 255, 255, .16); }
.cc-wb-editor-foot { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.cc-wb-input { flex: 1 1 200px; min-width: 0; padding: 6px 10px; border-radius: 8px; border: .5px solid var(--dsw-alias-border-l2, #00000022); background: rgba(255, 255, 255, .75); color: inherit; font: inherit; font-size: 12.5px; box-sizing: border-box; }
[data-ds-dark-theme] .cc-wb-input { background: rgba(15, 18, 28, .65); border-color: rgba(255, 255, 255, .16); }
.cc-wb-history { display: grid; grid-template-columns: minmax(210px, 260px) minmax(0, 1fr); min-height: 340px; }
@media (max-width: 680px) { .cc-wb-history { grid-template-columns: 1fr; } }
.cc-wb-commits { border-right: .5px solid var(--dsw-alias-border-l2, #0000001a); overflow: auto; max-height: 460px; padding: 8px; display: grid; gap: 4px; align-content: start; }
.cc-wb-commit { display: grid; gap: 2px; width: 100%; padding: 8px 10px; border-radius: 8px; border: .5px solid transparent; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.cc-wb-commit:hover { background: rgba(47, 107, 255, .07); }
.cc-wb-commit[aria-current="true"] { background: rgba(47, 107, 255, .12); border-color: rgba(47, 107, 255, .28); }
.cc-wb-commit b { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-wb-commit small { font-size: 11px; opacity: .62; font-variant-numeric: tabular-nums; }
.cc-wb-diff-pane { padding: 10px 14px 16px; overflow: auto; max-height: 460px; display: grid; gap: 8px; align-content: start; }
.cc-wb-diff-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; }
.cc-wb-diff { margin: 0; padding: 8px 0; border-radius: 10px; background: rgba(15, 23, 42, .04); border: .5px solid var(--dsw-alias-border-l2, #00000016); font: 11.5px/1.55 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-x: auto; }
[data-ds-dark-theme] .cc-wb-diff { background: rgba(0, 0, 0, .28); }
.cc-diff-line { display: block; padding: 0 10px; white-space: pre; }
.cc-diff-line[data-kind="add"] { background: rgba(22, 163, 74, .16); color: #15803d; }
.cc-diff-line[data-kind="del"] { background: rgba(220, 38, 38, .14); color: #b91c1c; }
.cc-diff-line[data-kind="hunk"] { background: rgba(47, 107, 255, .1); color: #2f6bff; }
.cc-diff-line[data-kind="meta"] { opacity: .55; }
[data-ds-dark-theme] .cc-diff-line[data-kind="add"] { color: #86efac; }
[data-ds-dark-theme] .cc-diff-line[data-kind="del"] { color: #fca5a5; }
[data-ds-dark-theme] .cc-diff-line[data-kind="hunk"] { color: #93c5fd; }
.cc-console-body { padding: 14px 18px 20px; overflow: auto; display: grid; gap: 14px; align-content: start; }
.cc-console-grid { display: grid; gap: 8px; }
.cc-console-card { padding: 12px 14px; border-radius: 12px; border: .5px solid var(--dsw-alias-border-l2, #0000001a); background: rgba(255, 255, 255, .52); display: grid; gap: 6px; }
[data-ds-dark-theme] .cc-console-card { background: rgba(255, 255, 255, .04); border-color: rgba(255, 255, 255, .12); }
.cc-console-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.cc-badge { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; background: rgba(47, 107, 255, .12); color: #2f6bff; }
.cc-badge[data-tone="ok"] { background: rgba(22, 163, 74, .14); color: #15803d; }
.cc-badge[data-tone="warn"] { background: rgba(229, 154, 0, .16); color: #a16207; }
.cc-badge[data-tone="error"], .cc-badge[data-tone="critical"] { background: rgba(220, 38, 38, .15); color: #b91c1c; }
[data-ds-dark-theme] .cc-badge[data-tone="ok"] { color: #86efac; }
[data-ds-dark-theme] .cc-badge[data-tone="warn"] { color: #fde047; }
[data-ds-dark-theme] .cc-badge[data-tone="error"], [data-ds-dark-theme] .cc-badge[data-tone="critical"] { color: #fca5a5; }
.cc-form-field { display: grid; gap: 4px; font-size: 12px; }
.cc-form-field label { font-weight: 500; opacity: .82; }
.cc-check-row { display: flex; flex-wrap: wrap; gap: 12px; font-size: 12px; align-items: center; }
.cc-check-row label { display: inline-flex; align-items: center; gap: 5px; cursor: pointer; }
.cc-mod-paused { margin-left: 5px; padding: 1px 5px; border-radius: 5px; font-size: 10px; font-style: normal; font-weight: 600; background: rgba(224, 70, 70, .14); color: #b91c1c; vertical-align: 1px; }
[data-ds-dark-theme] .cc-mod-paused { color: #fca5a5; background: rgba(224, 70, 70, .2); }
.cc-wb-tabs { flex-wrap: wrap; }
/* 设置 →「个人资料」 */
.cc-profile { display: grid; gap: 16px; max-width: 420px; font-size: 13px; }
.cc-profile-card { display: flex; align-items: center; gap: 10px; }
.cc-profile-card b { display: block; font-size: 14px; font-weight: 600; }
.cc-profile-card small, .cc-profile-field small { display: block; font-size: 11px; opacity: .6; }
.cc-profile-field { display: grid; gap: 6px; }
.cc-profile-field span { font-weight: 500; }
.cc-profile-field input { padding: 7px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l3, #d9deec); background: var(--dsw-alias-bg-base, #fff); color: inherit; font: inherit; }
.cc-profile-field input:focus { outline: 2px solid #4d6bfe; outline-offset: 0; border-color: transparent; }
.cc-profile-actions { display: flex; gap: 8px; }
.cc-profile-actions button { padding: 6px 14px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l3, #d9deec); background: transparent; color: inherit; font: inherit; cursor: pointer; }
.cc-profile-actions .cc-profile-save { background: #4d6bfe; border-color: #4d6bfe; color: #fff; }
.cc-profile-actions button[disabled] { opacity: .45; cursor: default; }
.cc-icon-btn { display: grid; place-items: center; width: 38px; height: 38px; padding: 0; border: 1px solid transparent; border-radius: 50%; corner-shape: round; background: transparent; color: var(--dsw-alias-label-secondary, #5d6480); cursor: pointer; transition: background .15s, border-color .15s, box-shadow .15s; }
.cc-icon-btn:hover { background: rgba(255, 255, 255, .62); border-color: rgba(47, 107, 255, .16); box-shadow: 0 2px 8px -4px rgba(47, 107, 255, .24); }
[data-ds-dark-theme] .cc-icon-btn:hover { background: rgba(255, 255, 255, .08); border-color: rgba(129, 148, 255, .24); box-shadow: 0 2px 10px -4px rgba(129, 148, 255, .32); }
.cc-icon-btn:focus-visible { outline: 2px solid #4d6bfe; outline-offset: 2px; }

/* 会话头部：头像 + 名称 + 一行状态 */
.cc-head { display: inline-flex; align-items: center; gap: 10px; min-width: 0; }
.cc-head .cc-av { width: 34px; height: 34px; }
.cc-head-t { display: flex; flex-direction: column; min-width: 0; line-height: 1.25; }
.cc-head-t b { font-size: 15.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cc-head-t small { font-size: 12px; color: var(--dsw-alias-label-tertiary, #9096a4); }
.cc-head-t small[data-running] { color: var(--cc-ok); }
[data-composer-card][data-cc-bubbles] { margin-top: 52px; }

/* 星铃顶部悬浮区：由下至上、由浅及深的半透明渐变背景遮罩，底部自然消融；首条消息仍在星铃下方，上滚文字平滑融入遮罩背后而不生硬截断。 */
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) {
	--cc-pet-fade-rgb: 247, 246, 243;
	position: absolute !important; top: 0; left: 0; right: 0; z-index: 15;
	height: 176px !important; min-height: 0 !important;
	padding: max(8px, env(safe-area-inset-top)) 10px 8px 10px !important;
	box-sizing: border-box; align-items: flex-start; flex-shrink: 0;
	border-bottom: 0 !important; background: transparent !important;
	pointer-events: none;
}
body[data-ds-dark-theme] [class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) {
	--cc-pet-fade-rgb: 6, 6, 9;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) {
	--cc-pet-fade-rgb: 255, 255, 255;
}
html[data-cc-skin="classic"] body[data-ds-dark-theme] [class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) {
	--cc-pet-fade-rgb: 21, 21, 23;
}
/* 背景模糊层严格在最底（z:0），渐变色罩在 z:1，所有顶栏控件（含 display: contents 槽位内部）一律抬到 z:3~4，绝不糊掉任何顶栏按钮 */
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"])::after {
	content: ""; position: absolute; inset: 0; z-index: 0; pointer-events: none;
	-webkit-backdrop-filter: blur(8px) saturate(125%);
	backdrop-filter: blur(8px) saturate(125%);
	-webkit-mask-image: linear-gradient(to top, transparent 0%, rgba(0, 0, 0, .28) 32%, #000 78%);
	mask-image: linear-gradient(to top, transparent 0%, rgba(0, 0, 0, .28) 32%, #000 78%);
}
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"])::before {
	content: ""; position: absolute; inset: 0; z-index: 1; pointer-events: none;
	background: linear-gradient(
		to top,
		rgba(var(--cc-pet-fade-rgb), 0) 0%,
		rgba(var(--cc-pet-fade-rgb), .18) 20%,
		rgba(var(--cc-pet-fade-rgb), .50) 48%,
		rgba(var(--cc-pet-fade-rgb), .78) 76%,
		rgba(var(--cc-pet-fade-rgb), .92) 100%
	);
}
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) > :not([data-slot]),
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) > [data-slot="conversation.session.header"] > :not([data-slot]),
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) :is([class*="_headerCorner"], [class*="_titleRow"], [class*="_headerLeading"], [class*="_headerActions"], [class*="_headerUtilities"]) {
	position: relative; z-index: 3; pointer-events: none;
}
[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) :is(button, a, [role="button"], [tabindex], .cc-header-more) {
	position: relative; z-index: 4; pointer-events: auto;
}
[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) {
	padding-top: 162px !important;
}
.cc-chat-pet { position: fixed; z-index: 20; display: flex; flex-direction: column; align-items: center; gap: 4px; transform: translateX(-50%); pointer-events: none; }
.cc-chat-pet-art { display: grid; place-items: end center; height: 116px; width: 90px; filter: drop-shadow(0 5px 9px rgba(68, 56, 128, .16)); }
.cc-chat-pet-art > img { width: 79px; height: 116px; object-fit: contain; transform-origin: 50% 95%; animation: cc-pet-breathe 3.4s ease-in-out infinite; }
.cc-chat-pet-label { display: flex; align-items: center; gap: 6px; min-height: 30px; padding: 5px 12px; border: 1px solid rgba(77,107,254,.28); border-radius: 999px; corner-shape: round; background: linear-gradient(135deg, rgba(77,107,254,.12), rgba(20,163,168,.09)), rgba(255,255,255,.74); backdrop-filter: blur(16px) saturate(145%); -webkit-backdrop-filter: blur(16px) saturate(145%); color: var(--dsw-alias-label-primary, #242039); box-shadow: 0 8px 20px -10px rgba(77,107,254,.42), 0 1px 0 rgba(255,255,255,.75) inset; font: inherit; font-size: 11px; white-space: nowrap; pointer-events: auto; cursor: pointer; }
.cc-chat-pet-label { max-width: min(360px, calc(100vw - 116px)); }
.cc-chat-pet-label > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.cc-chat-pet-label::before, .cc-chat-pet-label > span:last-child { flex-shrink: 0; }
.cc-chat-pet-label::before { content: ""; width: 5px; height: 5px; border-radius: 50%; background: #8b93ab; }
.cc-chat-pet[data-busy] .cc-chat-pet-label::before { background: var(--cc-ok, #14a388); }
.cc-chat-pet[data-alert="waiting"] .cc-chat-pet-label { border-color: rgba(229, 154, 0, .52); }
.cc-chat-pet[data-alert="waiting"] .cc-chat-pet-label::before { background: #e59a00; }
.cc-chat-pet[data-alert="paused"] .cc-chat-pet-label { border-color: rgba(224, 70, 70, .52); }
.cc-chat-pet[data-alert="paused"] .cc-chat-pet-label::before { background: #e04646; }
.cc-chat-pet-label:focus-visible { outline: 2px solid var(--cc-accent, #4d6bfe); outline-offset: 3px; }
[data-ds-dark-theme] .cc-chat-pet-label { background: linear-gradient(135deg, rgba(77,107,254,.22), rgba(20,163,168,.16)), rgba(20,19,25,.78); border-color: rgba(129,148,255,.42); box-shadow: 0 10px 24px -10px rgba(77,107,254,.55), 0 1px 0 rgba(244,242,248,.12) inset; }
[data-ds-dark-theme] .cc-chat-pet[data-alert="waiting"] .cc-chat-pet-label { border-color: rgba(253, 224, 71, .52); }
[data-ds-dark-theme] .cc-chat-pet[data-alert="paused"] .cc-chat-pet-label { border-color: rgba(252, 165, 165, .52); }
@keyframes cc-pet-breathe { 50% { transform: translateY(-2px) rotate(1deg); } }
@media (prefers-reduced-motion: reduce) { .cc-chat-pet-art > img { animation: none; } }

.cc-perch { position: fixed; z-index: 20; pointer-events: none; transform-origin: 50% 100%; filter: drop-shadow(0 6px 8px rgba(20, 30, 90, .22)); }
/* 气泡始终单行，放不下就横向滚动（右侧渐隐），停靠带高度固定，不会叠高压住上方消息 */
.cc-bubbles {
	position: fixed; z-index: 20; display: flex; flex-wrap: nowrap; gap: 10px; align-items: center;
	padding: 6px 4px 8px; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; pointer-events: auto;
	-webkit-mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent); mask-image: linear-gradient(90deg, #000 calc(100% - 28px), transparent);
}
.cc-bubbles::-webkit-scrollbar { display: none; }
.cc-bubbles:empty { display: none; }
.cc-bubble { flex: none; }
/* Glow 磨砂胶囊气泡：半透明磨砂 + 对应主题色微光描边与投影；真正的胶囊圆角 */
.cc-bubble {
	--bub: var(--cc-wk, #4d6bfe);
	pointer-events: auto; position: relative; display: inline-flex; align-items: center; gap: 8px; max-width: 340px;
	min-height: 34px; padding: 5px 14px 5px 5px; border-radius: 999px; corner-shape: round; cursor: pointer; font: inherit; font-size: 14px;
	color: var(--dsw-alias-label-primary, #141319);
	background: color-mix(in srgb, var(--bub) 10%, rgba(255, 255, 255, .74));
	backdrop-filter: blur(16px) saturate(145%);
	-webkit-backdrop-filter: blur(16px) saturate(145%);
	border: 1px solid color-mix(in srgb, var(--bub) 28%, transparent);
	box-shadow: 0 8px 20px -10px color-mix(in srgb, var(--bub) 42%, transparent), 0 1px 0 rgba(255, 255, 255, .75) inset;
	transition: transform .2s cubic-bezier(.16, 1, .3, 1), background .3s, border-color .3s, box-shadow .3s;
}
[data-ds-dark-theme] .cc-bubble {
	color: #F4F2F8;
	background: color-mix(in srgb, var(--bub) 18%, rgba(20, 19, 25, .78));
	border-color: color-mix(in srgb, var(--bub) 42%, transparent);
	box-shadow: 0 10px 24px -10px color-mix(in srgb, var(--bub) 55%, transparent), 0 1px 0 rgba(244, 242, 248, .12) inset;
}
.cc-bubble:hover { background: color-mix(in srgb, var(--bub) 15%, rgba(255, 255, 255, .82)); }
[data-ds-dark-theme] .cc-bubble:hover { background: color-mix(in srgb, var(--bub) 24%, rgba(20, 19, 25, .84)); }
.cc-bubble:focus-visible { outline: 2px solid var(--bub); outline-offset: 2px; }
/* 图标：无底色。Worker 是几颗大小不等的小圆绕同一个圆心转（颗数按序号 3、4、5、6 递增，每转满几圈重合一次）；外援是官方 Gemini 彩标，转速同 Worker */
.cc-b-idx { flex: none; position: relative; width: 16px; height: 16px; margin-left: 8px; display: grid; place-items: center; }
.cc-b-idx > svg { width: 16px; height: 16px; fill: var(--bub); overflow: visible; }
.cc-b-wk .cc-wsat { transform: rotate(var(--a, 0deg)); transform-origin: 12px 12px; transform-box: view-box; animation: cc-sat var(--T, 2.6s) cubic-bezier(.3, .5, .5, .775) infinite; animation-delay: calc(var(--T, 2.6s) * -.35); }
@keyframes cc-sat { from { transform: rotate(var(--a, 0deg)); } to { transform: rotate(calc(var(--a, 0deg) + var(--n) * 360deg)); } }
.cc-b-text { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
/* 模型、思考强度只在悬停时显示，平时气泡只有任务名 */
.cc-b-meta { display: none; color: var(--dsw-alias-label-secondary, #5d6480); }
.cc-bubble:hover .cc-b-meta { display: inline; }
[data-ds-dark-theme] .cc-b-meta { color: #b9bfd6; }
/* 停止按钮：平时隐藏，悬停或聚焦气泡时在右侧淡入，融入磨砂胶囊风格 */
.cc-b-stop {
	display: none; place-items: center; flex: none; width: 20px; height: 20px; padding: 0; margin: 0 -2px 0 0;
	border: 0; border-radius: 50%; corner-shape: round; background: transparent; cursor: pointer;
	color: var(--dsw-alias-label-secondary, #5d6480); transition: background .15s, color .15s, transform .12s;
}
.cc-b-stop svg { width: 12px; height: 12px; fill: currentColor; display: block; }
.cc-bubble:hover .cc-b-stop, .cc-bubble:focus-within .cc-b-stop { display: inline-grid; }
.cc-bubble:has(.cc-b-stop):hover, .cc-bubble:has(.cc-b-stop):focus-within { padding-right: 8px; }
.cc-b-stop:hover { background: color-mix(in srgb, #e5484d 14%, transparent); color: #e5484d; }
.cc-b-stop:active { transform: scale(.9); }
.cc-b-stop:disabled { opacity: .45; cursor: default; pointer-events: none; }
.cc-b-stop:focus-visible { outline: 2px solid #e5484d; outline-offset: 1px; }
[data-ds-dark-theme] .cc-b-stop { color: #b9bfd6; }
[data-ds-dark-theme] .cc-b-stop:hover { background: color-mix(in srgb, #e5484d 24%, transparent); color: #ff6b6f; }
/* 外援的进度（用时、最近一步）一直显示：手机上没有悬停 */
.cc-b-prog { color: var(--dsw-alias-label-secondary, #5d6480); }
[data-ds-dark-theme] .cc-b-prog { color: #b9bfd6; }
.cc-b-dot { display: none; }
.cc-bubble.cc-done { --bub: var(--cc-ok); }
.cc-bubble.cc-failed { --bub: #e5484d; }
.cc-bubble.cc-pop { pointer-events: none; }
/* 外援（Antigravity）：Gemini 用官方彩标，磨砂底 + 微光描边；Claude 用陶土色星芒 */
.cc-bubble.cc-gemini { --bub: #2F6BFF; cursor: default; background: rgba(255, 255, 255, .78); border-color: rgba(47, 107, 255, .20); }
.cc-bubble.cc-gemini:hover { background: rgba(255, 255, 255, .86); transform: none; }
[data-ds-dark-theme] .cc-bubble.cc-gemini, [data-ds-dark-theme] .cc-bubble.cc-gemini:hover { background: rgba(20, 19, 25, .80); border-color: rgba(129, 148, 255, .28); }
.cc-bubble.cc-claude { --bub: #E07A2E; }
.cc-bubble.cc-gemini.cc-done, .cc-bubble.cc-gemini.cc-failed { --bub: var(--cc-ok); }
.cc-bubble.cc-gemini.cc-failed { --bub: #e5484d; }
.cc-b-gem { width: 20px; height: 20px; margin: 0 2px 0 5px; display: block; }
.cc-b-gem svg { width: 20px; height: 20px; display: block; }
.cc-gemini.cc-run .cc-b-gem { animation: cc-gem-spin 2.6s cubic-bezier(.3, .5, .5, .775) infinite; }
.cc-gemini .cc-b-idx.cc-b-tick { width: 20px; height: 20px; margin: 0 2px 0 5px; }
.cc-gemini .cc-b-idx.cc-b-tick > svg { width: 20px; height: 20px; }
@keyframes cc-gem-spin { to { transform: rotate(360deg); } }
/* Muse 云端外援气泡：磨砂紫调风格，等审批时标琥珀色 */
.cc-bubble.cc-muse { --bub: #7c3aed; cursor: default; background: rgba(255, 255, 255, .78); border-color: rgba(124, 58, 237, .22); }
.cc-bubble.cc-muse:hover { background: rgba(255, 255, 255, .86); transform: none; }
[data-ds-dark-theme] .cc-bubble.cc-muse, [data-ds-dark-theme] .cc-bubble.cc-muse:hover { --bub: #a78bfa; background: rgba(20, 19, 25, .80); border-color: rgba(167, 139, 250, .30); }
.cc-bubble.cc-muse.cc-done { --bub: var(--cc-ok); }
.cc-bubble.cc-muse.cc-failed { --bub: #e5484d; }
.cc-bubble.cc-muse.cc-approval { border-color: color-mix(in srgb, #f59e0b 55%, transparent); }
.cc-b-muse { width: 20px; height: 20px; margin: 0 2px 0 5px; display: grid; place-items: center; color: var(--bub); }
.cc-b-muse svg { width: 18px; height: 18px; display: block; }
.cc-muse.cc-run .cc-b-muse svg { animation: cc-muse-pulse 2.4s ease-in-out infinite; }
.cc-muse .cc-b-idx.cc-b-tick { width: 20px; height: 20px; margin: 0 2px 0 5px; }
.cc-muse .cc-b-idx.cc-b-tick > svg { width: 20px; height: 20px; }
@keyframes cc-muse-pulse { 0%, 100% { transform: scale(1) rotate(0deg); opacity: 1; } 50% { transform: scale(.86) rotate(12deg); opacity: .72; } }
/* 模块有新消息：头像（鲸）吐出一个空心的小水泡，飘在头像右上角外；1px 细边、近乎透明，不抢头像；点进去后水泡破掉 */
.cc-unread {
	position: absolute; top: -7px; right: -8px; width: 11px; height: 11px; pointer-events: none;
	border-radius: 50%; corner-shape: round; box-sizing: border-box;
	border: 1px solid var(--cc-bub, #4d6bfe);
	background: color-mix(in srgb, var(--cc-bub, #4d6bfe) 6%, var(--dsw-alias-bg-base, #fff));
	animation: cc-unread-blow .9s cubic-bezier(.2, .7, .2, 1) both;
}
.cc-unread[data-phase="out"] { animation: cc-unread-pop .45s ease-out forwards; }
@keyframes cc-unread-blow { 0% { transform: translate(-13px, 14px) scale(.2); opacity: 0; } 35% { opacity: 1; } 75% { transform: translate(.5px, -1.5px) scale(1.06); } 100% { transform: none; opacity: 1; } }
@keyframes cc-unread-pop { 0% { transform: scale(1); opacity: 1; } 35% { transform: scale(1.35); opacity: .9; border-width: 1px; } 100% { transform: scale(1.8); opacity: 0; border-width: .5px; filter: blur(1.5px); } }
.cc-bubble-ghost { position: fixed; z-index: 30; margin: 0; box-sizing: border-box; pointer-events: none; will-change: transform, opacity; }
.cc-dock-anchor { display: none; }

@keyframes cc-sprite-frames { to { background-position-x: calc(-1 * var(--sprite-width) * var(--sprite-frames)); } }
@keyframes cc-pod-orbit { from { transform: rotate(-12deg); } to { transform: rotate(10deg); } }
@keyframes cc-pod-bud { 0% { transform: translate(0, 0) scale(.3); opacity: 1; } 70% { opacity: 1; } 100% { transform: translate(30px, -30px) scale(.9); opacity: 0; } }
@keyframes cc-pod-merge { 0% { transform: none; } 100% { transform: translate(-24px, 20px) scale(.4); opacity: 0; } }
@keyframes cc-pod-squash { 0% { transform: none; } 30% { transform: scale(1.06, .94); } 100% { transform: none; } }
@keyframes cc-pod-gulp { 0% { transform: none; } 30% { transform: scale(1.07); } 100% { transform: none; } }
@keyframes cc-pulse { 50% { opacity: .35; transform: scale(.7); } }
@keyframes cc-rise { from { opacity: 0; transform: translateY(4px); } }

/* ── 按原型（ui-prototype/assistant-layout.html）放大一号：标识、模块行、会话头部、气泡、输入框，对话区不再显得空 ── */
/* 侧栏顶部 Pod 标识是主标识：不加底，图形放大到 48px，比旁边的名字还大。
   原生品牌按钮只有 24px 高且裁掉溢出（外层 60px 的标识行也裁），图形会被切掉上下边：放开高度和裁切 */
/* 字形在 64 格里实际只占 72% 的高度：图标尺寸 = 字号 × 2 ÷ 0.72，看上去正好是文字的两倍高 */
[class*="_wide"] .cc-brand-mark { transition: transform .2s cubic-bezier(.2, .8, .2, 1); }
[class*="_wide"] .cc-brand-mark:hover { transform: translateY(-1px); }
[class*="_wide"] .cc-brand-mark .cc-pod {
	width: 42px; height: 42px; color: inherit;
	--cc-brand-g1: rgba(56, 128, 255, .82);
	--cc-brand-g2: rgba(34, 92, 255, .92);
	--cc-brand-stroke: rgba(47, 107, 255, .85);
	filter: drop-shadow(0 0 10px rgba(47, 107, 255, .46)) drop-shadow(0 3px 5px rgba(20, 30, 80, .16));
}
[data-ds-dark-theme] [class*="_wide"] .cc-brand-mark .cc-pod {
	--cc-brand-g1: rgba(96, 158, 255, .86);
	--cc-brand-g2: rgba(47, 107, 255, .92);
	--cc-brand-stroke: rgba(140, 188, 255, .88);
	filter: drop-shadow(0 0 12px rgba(64, 128, 255, .64)) drop-shadow(0 3px 6px rgba(0, 0, 0, .40));
}
[class*="_wide"] .cc-brand-mark .cc-pod circle {
	fill: url(#cc-pod-brand-grad);
	stroke: var(--cc-brand-stroke, rgba(47, 107, 255, .85));
	stroke-width: 1.25;
}
button[class*="_brand"]:has(.cc-brand-hit), [class*="_brandIdentity"]:has(.cc-brand-hit), [class*="_logoRow"]:has(.cc-brand-hit) { overflow: visible !important; }
button[class*="_brand"][class*="_wide"]:has(.cc-brand-hit), [class*="_wide"] [class*="_brandIdentity"]:has(.cc-brand-hit) { height: auto !important; }
[class*="_brandIdentity"]:has(.cc-brand-hit) { gap: 12px; align-items: center; }
.cc-brand-name { font-size: 21px; top: 0; }
/* 模块行：头像 40px，名字 15px，说明 13px（按 polish-a 原型 + Glow 玻璃悬浮/选中态） */
.cc-mod { grid-template-columns: 40px minmax(0, 1fr) auto; column-gap: 14px; row-gap: 2px; padding: 12px; margin-bottom: 4px; border: 1px solid transparent; border-radius: 12px; transition: background .15s, border-color .15s, box-shadow .15s, transform .12s cubic-bezier(.2, .8, .2, 1); }
.cc-mod:hover { background: rgba(255, 255, 255, .54); border-color: rgba(47, 107, 255, .10); box-shadow: 0 4px 12px -10px rgba(20, 30, 80, .18); }
[data-ds-dark-theme] .cc-mod:hover { background: rgba(255, 255, 255, .055); border-color: rgba(129, 148, 255, .14); box-shadow: 0 4px 14px -10px rgba(0, 0, 0, .45); }
.cc-mod:active { transform: scale(.97); }
.cc-mod[aria-current="true"] { background: linear-gradient(135deg, rgba(47, 107, 255, .10), rgba(20, 163, 168, .06)), rgba(255, 255, 255, .78); border-color: rgba(47, 107, 255, .20); box-shadow: 0 6px 18px -12px rgba(47, 107, 255, .34), 0 1px 0 rgba(255, 255, 255, .82) inset; }
[data-ds-dark-theme] .cc-mod[aria-current="true"] { background: linear-gradient(135deg, rgba(47, 107, 255, .20), rgba(20, 163, 168, .12)), rgba(20, 19, 25, .82); border-color: rgba(129, 148, 255, .28); box-shadow: 0 8px 22px -12px rgba(47, 107, 255, .44), 0 1px 0 rgba(244, 242, 248, .08) inset; }
.cc-mod .cc-av { width: 40px; height: 40px; }
.cc-mod-name { font-size: 15px; }
.cc-mod-name em { font-style: normal; font-weight: 400; font-size: 13px; color: var(--dsw-alias-label-tertiary, #9096a4); margin-left: 8px; }
.cc-mod-time { font-size: 12px; }
.cc-mod-sub { font-size: 13px; }
.cc-mods-group { font-size: 12px; padding: 14px 10px 6px; }
.cc-search { height: 38px; }
.cc-search input { font-size: 14px; }
/* 运行中的绿色（原型）：浅色 #0f8a52，深色提亮 */
:root { --cc-ok: #0f8a52; }
[data-ds-dark-theme] { --cc-ok: #3fcf8e; }
/* 大屏（≥1600px）：dsh 的左栏固定 280px，在 2K/4K 屏上只占一成多，显得又窄又小。
   按原型的比例把左栏放宽到约 15% 屏宽（300–400px），里面的头像和文字再大一号。
   只在右侧面板关着时改：右侧面板开着时列宽由 dsh 现算，不去动它。左栏宽度由这里定，拖动边线调宽度在大屏上不再生效 */
@media (min-width: 1600px) {
	:root { --cc-side: clamp(300px, 15vw, 400px); }
	[class*="_frame"][style*="grid-template-columns"][data-rightbar-collapsed]:not([data-sidebar-collapsed]) { grid-template-columns: var(--cc-side) minmax(0, 1fr) minmax(0, 0) !important; }
	[class*="_frame"][data-rightbar-collapsed]:not([data-sidebar-collapsed]) [data-slot="sidebar"] > [class*="_root"] { width: var(--cc-side) !important; }
	[class*="_frame"][data-rightbar-collapsed]:not([data-sidebar-collapsed]) > [class*="_handle"][style*="left"] { left: var(--cc-side) !important; pointer-events: none; }
	[class*="_wide"] .cc-brand-mark .cc-pod { width: 52px; height: 52px; }
	.cc-brand-name { font-size: 22px; }
	.cc-mod { grid-template-columns: 44px minmax(0, 1fr) auto; padding: 14px; margin-bottom: 6px; border-radius: 16px; }
	.cc-mod .cc-av { width: 44px; height: 44px; }
	.cc-mod-name em { font-size: 13.5px; }
	.cc-mod-sub { font-size: 13.5px; }
	.cc-mods-group { padding: 14px 12px 6px; }
	/* 对话区：原生一行最多 1100px、气泡最多 760px，2K 屏上两边空出一大片。加宽到 1440px，气泡和字号也跟着放大 */
	[data-chat-flow] { max-width: min(100% - 96px, 1440px) !important; }
	[data-composer-card] { max-width: calc(32px + min(100% - 96px, 1440px)) !important; }
	${RESPONSE_MD} > :not(hr) { max-width: min(100%, 1000px); }
	${RESPONSE_MD} { font-size: 17px; }
	${USER_BUBBLE} { font-size: 17px !important; }
	[data-composer-card] [data-composer-input], [data-composer-card] [data-composer-placeholder]::before { font-size: 17px !important; }
}
/* 桌面版式（对齐原型）：左上品牌整行上下撑开（上 10px、下 6px）、右移 10px；输入框底部留白 8px；左下用户栏高度固定为 64px */
@media (min-width: 768px) {
	[class*="_logoRow"]:has(.cc-brand-hit) { height: auto !important; min-height: 0 !important; padding: 10px 0 6px 10px !important; }
	.cc-head { margin-left: 12px; }
	[data-composer-card] { margin-bottom: 8px; }
}
@media (min-width: 1600px) { .cc-head { margin-left: 20px; } }
/* 会话头部：头像 44px，名字 17px、常规字重，两行之间留出空隙 */
.cc-head { gap: 12px; }
.cc-head .cc-av { width: 44px; height: 44px; }
.cc-head-t { line-height: 1.45; gap: 2px; }
.cc-head-t b { font-size: 17px; font-weight: 500; }
.cc-head-t small { font-size: 13px; }
/* 气泡：正文 16px、行高 1.6，内边距加大 */
${USER_BUBBLE} { font-size: 16px !important; line-height: 1.6 !important; padding: 12px 18px !important; }
${RESPONSE_MD} { font-size: 16px; line-height: 1.6; gap: 8px; }
${RESPONSE_MD} > :not(hr) { padding: 12px 18px; }
/* 输入框：两颗按钮 40px，文字 16px；发送键用主题蓝实心圆，图标沿用 dsh 原生的（深色主题用深色图标） */
[data-composer-card] { padding: 8px !important; }
[data-composer-card] [class*="_add"], [data-composer-card] [class*="_primary"] { width: 40px !important; height: 40px !important; min-width: 40px !important; backdrop-filter: blur(14px) saturate(150%); -webkit-backdrop-filter: blur(14px) saturate(150%); transition: transform .15s, background .2s, border-color .2s, box-shadow .2s; }
[data-composer-card] [data-composer-input], [data-composer-card] [data-composer-placeholder]::before { font-size: 16px !important; }
[data-composer-card] [class*="_add"] {
	background: linear-gradient(135deg, rgba(255, 255, 255, .74), rgba(235, 242, 255, .52)) !important;
	border: 1px solid rgba(47, 107, 255, .18) !important;
	color: var(--dsw-alias-label-primary, #141319) !important;
	box-shadow: 0 6px 14px -8px rgba(20, 30, 80, .24), 0 1px 0 rgba(255, 255, 255, .86) inset !important;
}
[data-composer-card] [class*="_add"]:hover {
	background: linear-gradient(135deg, rgba(255, 255, 255, .88), rgba(235, 242, 255, .68)) !important;
	border-color: rgba(47, 107, 255, .30) !important;
}
[data-ds-dark-theme] [data-composer-card] [class*="_add"] {
	background: linear-gradient(135deg, rgba(129, 148, 255, .20), rgba(20, 163, 168, .12)), rgba(36, 35, 48, .58) !important;
	border: 1px solid rgba(244, 242, 248, .20) !important;
	color: #F4F2F8 !important;
	box-shadow: 0 6px 16px -8px rgba(0, 0, 0, .55), 0 1px 0 rgba(255, 255, 255, .20) inset !important;
}
[data-ds-dark-theme] [data-composer-card] [class*="_add"]:hover {
	background: linear-gradient(135deg, rgba(129, 148, 255, .28), rgba(20, 163, 168, .18)), rgba(48, 46, 62, .66) !important;
	border-color: rgba(244, 242, 248, .32) !important;
}
[data-composer-card] [class*="_primary"] {
	background: linear-gradient(135deg, rgba(47, 107, 255, .84), rgba(20, 163, 168, .68)) !important;
	border: 1px solid rgba(255, 255, 255, .52) !important;
	color: #fff !important;
	box-shadow: 0 8px 18px -6px rgba(47, 107, 255, .52), 0 1px 0 rgba(255, 255, 255, .56) inset !important;
	opacity: 1 !important;
}
[data-composer-card] [class*="_primary"]:disabled {
	background: linear-gradient(135deg, rgba(47, 107, 255, .64), rgba(20, 163, 168, .52)) !important;
	border-color: rgba(47, 107, 255, .36) !important;
	color: #fff !important;
	box-shadow: 0 6px 14px -8px rgba(47, 107, 255, .38), 0 1px 0 rgba(255, 255, 255, .44) inset !important;
	opacity: 1 !important;
}
[data-ds-dark-theme] [data-composer-card] [class*="_primary"] {
	background: linear-gradient(135deg, rgba(79, 134, 255, .86), rgba(32, 186, 192, .72)) !important;
	border: 1px solid rgba(186, 206, 255, .58) !important;
	color: #fff !important;
	box-shadow: 0 8px 22px -6px rgba(64, 124, 255, .62), 0 1px 0 rgba(255, 255, 255, .36) inset !important;
}
[data-ds-dark-theme] [data-composer-card] [class*="_primary"]:disabled {
	background: linear-gradient(135deg, rgba(79, 134, 255, .68), rgba(32, 186, 192, .56)) !important;
	border-color: rgba(164, 188, 255, .44) !important;
	color: #fff !important;
	box-shadow: 0 6px 16px -8px rgba(64, 124, 255, .46), 0 1px 0 rgba(255, 255, 255, .28) inset !important;
	opacity: .94 !important;
}
/* 不显示思考过程：「已完成，用时 x 秒」这一行和折叠在里面的思考、工具调用、工作流卡片都不出现，只留你的消息和 Pod 说的话。
   需要你批准的操作不在此列（它们带 data-approval-key，单独显示）。 */
:is([data-chat-flow-kind="turn-process"], [data-turn-process-member], [data-step-process], [data-chat-flow-kind="workflow-run"]):not(:has([data-approval-key])):not(${MID_RESPONSE}) { display: none !important; }
/* 一轮中途说的话（说完又去调工具，如派发 Worker 时的状态表）原生折叠在「已完成」里（hidden="until-found"）；
   折叠入口已藏，不展开的话你只看到最后一句，还可能是「结果没变」这种接不上的话 */
${MID_RESPONSE} { content-visibility: visible !important; }
/* Pod 在干活时：原生的「深度求索中，用时 x 秒」运行指示（对话流末尾）整个藏起来，改成对话流末尾的一个「正在输入」气泡（流容器的 ::after，
   由 DockOverlay 用 data-cc-waiting 开关）：Pod 在想、或有 Worker / Gemini 在跑（含气泡飞回的那段）时一直在，任务全部结束后收起。
   它在流里占位置，所以不会盖住消息；出现和收起都是高度过渡，上面的消息平滑移动。原生指示只在 Pod 自己这一轮在跑时才有，Worker 单独在跑时是空的，所以不用它 */
[data-chat-running] { display: none !important; }
[data-chat-flow][data-cc-waiting]::after {
	content: ""; display: block; width: 52px; height: 36px; margin-top: 12px; margin-left: 10px; border-radius: 20px 20px 20px 6px; corner-shape: round; transform-origin: 0 100%;
	backdrop-filter: blur(18px) saturate(150%); -webkit-backdrop-filter: blur(18px) saturate(150%);
	border: 1px solid rgba(20, 163, 168, .24);
	box-shadow: 0 10px 26px -14px rgba(20, 163, 168, .32), 0 0 18px -10px rgba(224, 122, 46, .20), 0 1px 0 rgba(255, 255, 255, .86) inset;
	background:
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 14px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 23px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 32px 50% / 7px 7px no-repeat,
		linear-gradient(135deg, rgba(20, 163, 168, .12), rgba(224, 122, 46, .09)),
		rgba(255, 255, 255, .70);
	animation: cc-wait-in .34s cubic-bezier(.2, .8, .2, 1) both, cc-typing 1s ease-in-out .34s infinite;
}
[data-ds-dark-theme] [data-chat-flow][data-cc-waiting]::after {
	border-color: rgba(20, 163, 168, .34);
	box-shadow: 0 12px 30px -14px rgba(20, 163, 168, .38), 0 0 22px -8px rgba(224, 122, 46, .26), 0 1px 0 rgba(244, 242, 248, .14) inset;
	background:
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 14px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 23px 50% / 7px 7px no-repeat,
		radial-gradient(circle 3.5px, var(--dsw-alias-label-tertiary, #9096a4) 98%, transparent) 32px 50% / 7px 7px no-repeat,
		linear-gradient(135deg, rgba(20, 163, 168, .22), rgba(224, 122, 46, .16)),
		rgba(20, 19, 25, .70);
}
[data-chat-flow][data-cc-waiting="leaving"]::after { animation: cc-wait-out .24s ease both; }
@keyframes cc-wait-in { from { opacity: 0; height: 0; margin-top: 0; transform: translateY(8px) scale(.9); } }
@keyframes cc-wait-out { to { opacity: 0; height: 0; margin-top: 0; transform: scale(.9); } }
/* 一轮的操作行（时间、复制）平时看不见、悬停才出，但一直占着 33px：派出 Worker 后紧跟着「收到任务消息」时，这块空白很突兀，不占位 */
[data-chat-flow-kind="turn-tail"]:has(+ [data-chat-flow-kind="turn-trigger"]) { display: none; }
/* 派出 Worker 的这一轮刚说完时，操作行（复制、赞、踩、分享、时间）会先冒出来，等 Worker 回来又被「收到任务消息」顶掉：还在等的时候流末尾的操作行不显示，任务结束才出现 */
[data-chat-flow][data-cc-waiting="on"] [data-chat-flow-kind="turn-tail"]:last-child { display: none; }
/* 「收到任务消息」「子任务状态更新」：只留一行小字（图标、文字、时间），不做成占满整行的气泡；仍可点开（展开箭头不画） */
[data-turn-trigger] { background: none !important; border: 0 !important; box-shadow: none !important; padding: 0 !important; min-height: 0 !important; width: fit-content !important; max-width: 100%; }
[data-turn-trigger] > button { display: inline-flex !important; align-items: center; gap: 6px; width: auto !important; min-height: 0 !important; padding: 2px 4px !important; background: none !important; border: 0 !important; box-shadow: none !important; font-size: 12px !important; color: var(--dsw-alias-label-tertiary, #9096a4) !important; }
[data-turn-trigger] > button:hover { color: var(--dsw-alias-label-secondary, #5d6480) !important; }
[data-turn-trigger] > button > svg:last-child { display: none !important; }
[data-turn-trigger] [class*="_icon"] svg { width: 12px; height: 12px; }
[data-turn-trigger] [class*="_time"] { margin-left: 2px; opacity: .8; font-size: 12px; }
/* 兼容隐藏历史会话中以普通用户气泡形式发出的内部模块回执信封 */
[data-chat-flow-kind][data-cc-bus-receipt] { display: none !important; }
[data-chat-flow-kind="turn-tail"]:has(+ [data-chat-flow-kind][data-cc-bus-receipt]) { display: none !important; }
/* 点左上角 Pod 弹的是菜单，原生「打开侧边栏」提示不对题（手机上点一下也会冒出来），全部不显示 */
[role="tooltip"]${anyLabel("^", TEXT.openSidebar)} { display: none !important; }
/* 手机上没有快捷键，提示不带 aria-label，上面那条认不出来；触屏设备本来也没有悬停，提示一律不显示 */
@media (hover: none) { [role="tooltip"] { display: none !important; } }
/* 兜底：不管怎么触发（手机上先点输入框再点 Pod 也会冒），紧跟在含 Pod 的按钮后面的提示都不显示 */
button:has(.cc-brand-mark) ~ [role="tooltip"] { display: none !important; }
/* 手机上点按/长按 Pod 时不出灰色点按高亮和蓝色「选中」块 */
.cc-brand-mark, button:has(> .cc-pod-wrap), button:has(.cc-brand-mark) {
	-webkit-tap-highlight-color: transparent; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
}
/* 其它按钮、菜单项、侧栏行同理：点按不出高亮块，长按不选中按钮文字（对话正文仍可选中复制） */
button, [role="button"], [role="menuitem"], [role="tab"], [role="option"] {
	-webkit-tap-highlight-color: transparent; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
}
a { -webkit-tap-highlight-color: transparent; }
/* 键盘盖住页面时（浏览器不缩页面），整页高度收到键盘上方，输入框贴着键盘 */
html[data-cc-keyboard], html[data-cc-keyboard] body { height: var(--cc-vvh) !important; min-height: 0 !important; overflow: hidden !important; }
/* ---- 多设备与常用屏幕尺寸布局适配（按宽度/高度降序级联，互不冲突） ---- */
/* 1. 平板与窄桌面（768–1199px：iPad 竖/横屏、分屏窗口） */
@media (min-width: 768px) and (max-width: 1199px) {
	body { --dsh-chat-user-width: min(calc(100% - 48px), 900px); }
	${RESPONSE_MD} > :not(hr) { max-width: min(100%, 680px); }
	${USER_BUBBLE} { font-size: 15.5px !important; }
	${RESPONSE_MD} { font-size: 15.5px; }
	[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) { height: 168px !important; }
	[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
	[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) { padding-top: 154px !important; }
	.cc-chat-pet-art { position: relative; height: 106px; width: 82px; }
	.cc-chat-pet-art > img { height: 106px; width: 72px; }
	.cc-chat-pet-art > .cc-mascot { position: absolute; bottom: 0; left: 50%; transform: translateX(-50%) scale(.91); transform-origin: bottom center; }
	:has(> [data-composer-card]) { padding-bottom: max(8px, env(safe-area-inset-bottom)) !important; }
}
/* 2. 矮屏笔记本（≥768px 且视口高 ≤740px：如 1366×768 / 1280×720） */
@media (min-width: 768px) and (max-height: 740px) {
	[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) { height: 154px !important; }
	[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
	[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) { padding-top: 140px !important; }
	.cc-chat-pet-art { position: relative; height: 94px; width: 74px; }
	.cc-chat-pet-art > img { height: 94px; width: 64px; }
	.cc-chat-pet-art > .cc-mascot { position: absolute; bottom: 0; left: 50%; transform: translateX(-50%) scale(.81); transform-origin: bottom center; }
	.cc-chat-pet-label { min-height: 27px; font-size: 10.5px; }
}
/* 3. 大屏手机 / 折叠屏 / 小平板竖屏（≤767px） */
@media (max-width: 767px) {
	.cc-head .cc-av { width: 40px; height: 40px; }
	[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) {
		height: 156px !important; min-height: 0 !important;
		padding: max(8px, env(safe-area-inset-top)) 10px 6px 10px !important;
	}
	[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
	[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) { padding-top: 142px !important; }
	.cc-chat-pet-art { position: relative; height: 96px; width: 76px; }
	.cc-chat-pet-art > img { height: 96px; width: 66px; }
	.cc-chat-pet-art > .cc-mascot { position: absolute; bottom: 0; left: 50%; transform: translateX(-50%) scale(.83); transform-origin: bottom center; }
	.cc-chat-pet-label { min-height: 28px; padding: 4px 11px; font-size: 11px; max-width: calc(100vw - 112px); }
	[class*="_collapsed"] .cc-pod-wrap, [data-sidebar-collapsed="true"] .cc-header-more { width: 38px; height: 38px; }
	[class*="_collapsed"] .cc-pod-wrap { position: fixed; top: max(8px, env(safe-area-inset-top)); left: 10px; margin: 0; }
	[data-sidebar-collapsed="true"] .cc-head { padding-left: 50px; }
	.cc-head-t b { font-size: 16px; }
	.cc-head-t small { font-size: 12px; }
	${USER_BUBBLE} { font-size: 15px !important; line-height: 1.55 !important; padding: 10px 15px !important; }
	${RESPONSE_MD} { font-size: 15px; line-height: 1.55; gap: 7px; }
	${RESPONSE_MD} > :not(hr) { padding: 10px 15px; }
	/* 手机输入框：左右只留 10px，底部避开 iOS 安全区；输入字号保持 16px 防止 iOS 自动放大 */
	:has(> [data-composer-card]) { padding-left: 10px !important; padding-right: 10px !important; padding-bottom: max(8px, env(safe-area-inset-bottom)) !important; }
	[data-composer-card] { max-width: none !important; width: 100% !important; padding: 6px !important; }
	[data-composer-card] [class*="_add"], [data-composer-card] [class*="_primary"] { width: 36px !important; height: 36px !important; min-width: 36px !important; }
	[data-composer-card] [class*="_tools"], [data-composer-card] [class*="_trailing"] { min-height: 36px; gap: 0 !important; }
	[data-composer-card] [data-composer-input] { min-height: 36px !important; padding-top: 5.5px !important; padding-bottom: 5.5px !important; padding-left: 8px !important; font-size: 16px !important; }
	[data-composer-card] [data-composer-placeholder] { top: 5.5px !important; left: 8px !important; }
	[data-composer-card] [data-composer-placeholder]::before { font-size: 15px !important; }
	[data-composer-card] [data-input-scroll] { scrollbar-width: none; }
	[data-composer-card] [data-input-scroll]::-webkit-scrollbar { display: none; }
}
/* 4. 常规与小屏手机竖屏（≤560px：iPhone SE/15/16、主流 Android） */
@media (max-width: 560px) {
	[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) { height: 138px !important; }
	[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
	[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) { padding-top: 124px !important; }
	.cc-chat-pet-art { height: 80px; width: 64px; }
	.cc-chat-pet-art > img { height: 80px; width: 55px; }
	.cc-chat-pet-art > .cc-mascot { transform: translateX(-50%) scale(.69); }
	.cc-chat-pet-label { min-height: 26px; padding: 4px 10px; font-size: 10.5px; max-width: calc(100vw - 104px); }
	[class*="_collapsed"] .cc-pod-wrap, [data-sidebar-collapsed="true"] .cc-header-more { width: 36px; height: 36px; }
	${USER_BUBBLE} { font-size: 14.5px !important; padding: 9px 14px !important; }
	${RESPONSE_MD} { font-size: 14.5px; gap: 6px; }
	${RESPONSE_MD} > :not(hr) { padding: 9px 14px; }
}
/* 5. 横屏手机与超矮分屏窗口（视口高 ≤520px） */
@media (max-height: 520px) {
	[class*="_header"][data-cc-pet-header]:has(> [data-slot="conversation.session.header"]) { height: 118px !important; }
	[data-phase="active"]:has([class*="_header"][data-cc-pet-header]) [class*="_scroll"] > [data-chat-flow]:not([data-step-process-content]),
	[class*="_scroll"] > [data-chat-flow][data-cc-pet-flow]:not([data-step-process-content]) { padding-top: 104px !important; }
	.cc-chat-pet-art { position: relative; height: 66px; width: 54px; }
	.cc-chat-pet-art > img { height: 66px; width: 46px; }
	.cc-chat-pet-art > .cc-mascot { position: absolute; bottom: 0; left: 50%; transform: translateX(-50%) scale(.57); transform-origin: bottom center; }
	.cc-chat-pet-label { min-height: 24px; padding: 3px 9px; font-size: 10px; }
	[class*="_collapsed"] .cc-pod-wrap, [data-sidebar-collapsed="true"] .cc-header-more { width: 34px; height: 34px; }
}
/* 输入框旁的星铃可以点击换表情。 */
.cc-perch { filter: none; }
.cc-perch .cc-mascot { pointer-events: auto; cursor: pointer; padding: 0; border: 0; background: none; transition: filter .2s; }
.cc-perch .cc-mascot:hover { filter: drop-shadow(1px 0 0 #fff) drop-shadow(-1px 0 0 #fff) drop-shadow(0 1px 0 #fff) drop-shadow(0 -1px 0 #fff) brightness(1.04); }
[data-ds-dark-theme] .cc-perch .cc-mascot:hover { filter: drop-shadow(0 6px 16px rgba(0, 0, 0, .62)) brightness(1.05); }
.cc-perch::after { content: ""; position: absolute; left: 14%; right: 14%; bottom: -2px; height: 10px; border-radius: 50%; background: radial-gradient(closest-side, rgba(47, 69, 200, .22), transparent); pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
	.cc-mascot *, .cc-pod *, .cc-av *, .cc-av::after, .cc-bubble, .cc-bubble *, .cc-unread, .cc-menu, [data-chat-flow]::after, [data-cc-enter], [data-cc-revealing] > * { animation-duration: .01ms !important; animation-iteration-count: 1 !important; }
	.cc-sprite { transition: none; }
	.cc-sprite[data-active] { animation: none; }
}
/* 经典白：Glow 之前的 dsh 原生白天配色（数值取自 dsh 自带的浅色主题）。只在浅色下生效，深色仍是 Glow 深色；
   布局、字体和 Pod 的功能都不变，只去掉暖灰底色、微光、磨砂和彩色描边 */
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) {
	--dsw-alias-bg-base: #fff; --dsw-alias-bg-layer-1: #fff; --dsw-alias-bg-layer-2: #fff; --dsw-alias-bg-layer-3: #fff;
	--dsw-alias-bg-module-platform: #f5f6f7; --dsw-alias-interactive-bg-hover: #2631480f; --dsw-alias-interactive-bg-active: #2631481a;
	--dsw-alias-border-l3: #0000001f; --dsw-alias-border-l4: #00000029;
	--dsw-alias-label-primary: #0f1115; --dsw-alias-label-secondary: #61666b; --dsw-alias-label-tertiary: #81858c;
	--cc-accent: #4d6bfe;
	background-color: #fff !important;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-slot="root"] > [class*="_frame"] { background-color: #fff !important; background-image: none !important; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-slot="sidebar"] > [class*="_root"] {
	background-color: #f9fafb !important; background-image: none !important; backdrop-filter: none; -webkit-backdrop-filter: none;
	border-right: 1px solid #0000000f !important; box-shadow: none;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-slot="sidebar-right"] > * { background-color: #fff !important; backdrop-filter: none; -webkit-backdrop-filter: none; border-left-color: #0000000f; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-composer-card], html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-composer-card]:focus-within {
	background: #fff !important; backdrop-filter: none; -webkit-backdrop-filter: none;
	border: 1px solid #0000001f !important; box-shadow: 0 0 0 .5px rgba(0, 0, 0, .06), 0 6px 18px -10px rgba(0, 0, 0, .14) !important;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-menu,
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-composer-overlay] :is([role="listbox"], [role="menu"], [class*="_menu"], [class*="_panel"], [class*="_dialog"]) {
	background: #fff !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
	border: 1px solid #0000001f !important; box-shadow: 0 10px 30px -12px rgba(0, 0, 0, .22) !important;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-composer-overlay] [class*="_menu"] :is([role="listbox"], [role="menu"], [class*="_viewport"]) { background: transparent !important; border: 0 !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) ${USER_BUBBLE} { background: #f3f4f6 !important; backdrop-filter: none; -webkit-backdrop-filter: none; border: 1px solid transparent !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) ${RESPONSE_MD} > :not(hr) { background: #fff; backdrop-filter: none; -webkit-backdrop-filter: none; border: 1px solid #0000001a; box-shadow: none; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) ${RESPONSE_MD} > :not(hr):hover { border-color: #00000029; box-shadow: none; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-composer-card] [data-slot="conversation.input.attachments"] [class*="_card"],
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-message-attachments] [class*="_fileCard"] {
	background: #f5f6f7 !important; backdrop-filter: none; -webkit-backdrop-filter: none; border: 1px solid #0000001a !important; box-shadow: none !important;
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-message-attachments] button[data-variant] { border-color: #0000001a !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-me-av { background: #f5f6f7; border-color: #0000001a; box-shadow: none; color: #0f1115; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-me-btn:hover, html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-me-btn[aria-expanded="true"], html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-icon-btn:hover { background: #2631480f; border-color: transparent; box-shadow: none; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [class*="_collapsed"] .cc-pod-wrap,
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) [data-sidebar-collapsed="true"] .cc-header-more {
	background: #fff; backdrop-filter: none; -webkit-backdrop-filter: none;
	border-color: #0000001f; color: #0f1115; box-shadow: 0 4px 12px -6px rgba(0, 0, 0, .18);
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-guide-body {
	background: #fff; backdrop-filter: none; -webkit-backdrop-filter: none;
	border-color: #0000001a; box-shadow: 0 14px 36px -18px rgba(0, 0, 0, .18), 0 0 0 .5px rgba(0, 0, 0, .04);
}
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-guide-checks { background: #f9fafb; border-color: #00000012; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-guide-actions .cc-guide-done { background: #fff; border-color: #0000001f; }
html[data-cc-skin="classic"] body:not([data-ds-dark-theme]) .cc-guide-actions .cc-guide-done:hover { background: #f5f6f7; }
/* 经典深色：dsh 原生深色，盖掉 Glow 深色的磨砂和光晕 */
html[data-cc-skin="classic"] body[data-ds-dark-theme] {
	--dsw-alias-bg-base: var(--dsw-static-neutral-bluish-950, rgb(21, 21, 23)) !important;
	--dsw-alias-bg-layer-1: var(--dsw-static-neutral-bluish-875, rgb(35, 35, 36)) !important;
	--dsw-alias-bg-layer-2: var(--dsw-static-neutral-bluish-850, rgb(44, 44, 46)) !important;
	--dsw-alias-border-l2: rgba(255, 255, 255, .12) !important;
	--dsw-alias-border-l3: rgba(255, 255, 255, .16) !important;
	background: var(--dsw-static-neutral-bluish-950, rgb(21, 21, 23)) !important;
}
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-slot="root"] > [class*="_frame"] { background-color: var(--dsw-static-neutral-bluish-950, rgb(21, 21, 23)) !important; background-image: none !important; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-slot="sidebar"] > [class*="_root"] { background: var(--dsw-static-neutral-bluish-900, rgb(27, 27, 28)) !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important; border-right-color: rgba(255, 255, 255, .06) !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-slot="sidebar-right"] > * { background-color: var(--dsw-static-neutral-bluish-950, rgb(21, 21, 23)) !important; backdrop-filter: none; -webkit-backdrop-filter: none; border-left-color: rgba(255, 255, 255, .06); }
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-composer-card], html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-composer-card]:focus-within { background: var(--dsw-static-neutral-bluish-875, rgb(35, 35, 36)) !important; backdrop-filter: none; -webkit-backdrop-filter: none; border-color: rgba(255, 255, 255, .12) !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-menu, html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-reader,
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-composer-overlay] :is([role="listbox"], [role="menu"], [class*="_menu"], [class*="_panel"], [class*="_dialog"]) { background: var(--dsw-static-neutral-bluish-850, rgb(44, 44, 46)) !important; backdrop-filter: none; -webkit-backdrop-filter: none; border-color: rgba(255, 255, 255, .12) !important; box-shadow: 0 16px 40px -18px rgba(0, 0, 0, .6) !important; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] ${USER_BUBBLE} { background: var(--dsw-static-neutral-bluish-850, rgb(44, 44, 46)) !important; backdrop-filter: none; -webkit-backdrop-filter: none; border: 1px solid transparent !important; box-shadow: none !important; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] ${RESPONSE_MD} > :not(hr) { background: transparent; backdrop-filter: none; -webkit-backdrop-filter: none; border: 1px solid rgba(255, 255, 255, .1); box-shadow: none; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-me-av { background: var(--dsw-static-neutral-bluish-800, rgb(53, 54, 56)); border-color: rgba(255, 255, 255, .12); box-shadow: none; color: var(--dsw-static-neutral-bluish-50, rgb(249, 250, 251)); }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-me-btn:hover, html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-me-btn[aria-expanded="true"], html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-icon-btn:hover { background: rgba(255, 255, 255, .08); border-color: transparent; box-shadow: none; }
html[data-cc-skin="classic"] body[data-ds-dark-theme] [class*="_collapsed"] .cc-pod-wrap,
html[data-cc-skin="classic"] body[data-ds-dark-theme] [data-sidebar-collapsed="true"] .cc-header-more {
	background: var(--dsw-static-neutral-bluish-850, rgb(44, 44, 46)); backdrop-filter: none; -webkit-backdrop-filter: none;
	border-color: rgba(255, 255, 255, .14); color: #f4f2f8; box-shadow: 0 6px 16px -6px rgba(0, 0, 0, .55);
}
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-guide-body {
	background: var(--dsw-static-neutral-bluish-875, rgb(35, 35, 36)); backdrop-filter: none; -webkit-backdrop-filter: none;
	border-color: rgba(255, 255, 255, .12); box-shadow: 0 18px 44px -18px rgba(0, 0, 0, .65);
}
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-guide-checks { background: rgba(255, 255, 255, .04); border-color: rgba(255, 255, 255, .10); }

/* ---- Pod 融合浏览器右侧分屏（方案 A：纯净接管视口 + 完整官方控制台双视图） ---- */
.cc-header-actions-wrap { display: inline-flex; align-items: center; gap: 6px; position: relative; z-index: 4; }
.cc-browser-btn { position: relative; }
.cc-browser-btn[data-active="1"] {
	color: #0e9aa0 !important;
	border-color: rgba(20, 163, 168, .48) !important;
	box-shadow: 0 0 0 2px rgba(20, 163, 168, .18), 0 6px 16px -6px rgba(20, 163, 168, .35) !important;
}
[data-ds-dark-theme] .cc-browser-btn[data-active="1"] {
	color: #5ce1e6 !important;
	border-color: rgba(92, 225, 230, .52) !important;
	box-shadow: 0 0 0 2px rgba(20, 163, 168, .26), 0 6px 18px -6px rgba(20, 163, 168, .48) !important;
}
.cc-browser-dot {
	position: absolute; top: 4px; right: 4px; width: 7px; height: 7px; border-radius: 50%;
	background: #14b8a6; box-shadow: 0 0 0 2px rgba(255, 255, 255, .9), 0 0 8px rgba(20, 184, 166, .8);
	animation: cc-browser-pulse 2.2s ease-in-out infinite;
	pointer-events: none;
}
[data-ds-dark-theme] .cc-browser-dot { box-shadow: 0 0 0 2px rgba(20, 19, 25, .92), 0 0 9px rgba(45, 212, 191, .9); }
@keyframes cc-browser-pulse { 0%, 100% { transform: scale(1); opacity: 1; } 50% { transform: scale(1.24); opacity: .72; } }

@media (min-width: 900px) {
	html[data-cc-browser-open="1"] #root {
		width: calc(100vw - var(--cc-browser-w, 560px)) !important;
		max-width: calc(100vw - var(--cc-browser-w, 560px)) !important;
		transition: width .18s cubic-bezier(.22, 1, .36, 1);
	}
	html[data-cc-browser-dragging="1"] #root,
	html[data-cc-browser-dragging="1"] .cc-browser-pane { transition: none !important; user-select: none !important; }
	html[data-cc-browser-dragging="1"] .cc-browser-pane { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }
	html[data-cc-browser-dragging="1"] body { cursor: col-resize !important; user-select: none !important; }
	html[data-cc-browser-dragging="1"] :is(.cc-browser-iframe, .cc-browser-canvas) { pointer-events: none !important; }
}

.cc-browser-ime-proxy {
	position: absolute; left: 8px; top: 8px; width: 2px; height: 2px;
	opacity: 0; border: 0; padding: 0; margin: 0; background: transparent; color: transparent;
	pointer-events: none; font-size: 16px;
}

.cc-browser-pane {
	position: fixed; top: 0; right: 0; bottom: 0; width: var(--cc-browser-w, 560px); z-index: 42;
	display: flex; flex-direction: column; overflow: hidden; contain: layout style paint;
	background: linear-gradient(160deg, rgba(250, 252, 255, .92), rgba(242, 248, 252, .90));
	backdrop-filter: blur(18px) saturate(145%); -webkit-backdrop-filter: blur(18px) saturate(145%);
	border-left: 1px solid rgba(20, 163, 168, .22);
	box-shadow: -14px 0 38px -18px rgba(15, 23, 42, .22);
	color: #18202c;
}
[data-ds-dark-theme] .cc-browser-pane {
	background: linear-gradient(160deg, rgba(16, 18, 26, .95), rgba(12, 15, 22, .95));
	border-left-color: rgba(92, 225, 230, .20);
	box-shadow: -18px 0 46px -16px rgba(0, 0, 0, .68);
	color: #e8ecf5;
}
html[data-cc-skin="classic"] .cc-browser-pane { backdrop-filter: none; -webkit-backdrop-filter: none; background: #f8fafc; border-left-color: rgba(15, 23, 42, .12); }
html[data-cc-skin="classic"] body[data-ds-dark-theme] .cc-browser-pane { background: #17181c; border-left-color: rgba(255, 255, 255, .10); }

.cc-browser-resizer {
	position: absolute; top: 0; left: -6px; bottom: 0; width: 12px; cursor: col-resize; z-index: 8;
}
.cc-browser-resizer::after {
	content: ""; position: absolute; top: 50%; left: 4px; width: 4px; height: 56px; transform: translateY(-50%);
	border-radius: 99px; background: rgba(20, 163, 168, .44); transition: background .15s, height .15s, width .15s;
}
.cc-browser-resizer:hover::after, html[data-cc-browser-dragging="1"] .cc-browser-resizer::after {
	background: #14b8a6; width: 5px; height: 88px; box-shadow: 0 0 12px rgba(20, 184, 166, .55);
}

.cc-browser-bar {
	display: flex; align-items: center; gap: 6px; padding: 8px 10px 8px 12px; min-height: 46px; flex: none;
	border-bottom: 1px solid rgba(15, 23, 42, .08);
	background: rgba(255, 255, 255, .52);
}
[data-ds-dark-theme] .cc-browser-bar {
	border-bottom-color: rgba(255, 255, 255, .08);
	background: rgba(255, 255, 255, .03);
}
.cc-browser-subbar {
	display: flex; align-items: center; gap: 6px; padding: 6px 10px 6px 12px; flex: none;
	border-bottom: 1px solid rgba(15, 23, 42, .06);
	background: rgba(255, 255, 255, .36);
}
[data-ds-dark-theme] .cc-browser-subbar {
	border-bottom-color: rgba(255, 255, 255, .06);
	background: rgba(255, 255, 255, .02);
}
.cc-browser-title {
	display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; white-space: nowrap;
}
.cc-browser-live-pill {
	display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 99px;
	font-size: 11px; font-weight: 500; white-space: nowrap;
	background: rgba(20, 184, 166, .12); color: #0f766e; border: 1px solid rgba(20, 184, 166, .26);
}
[data-ds-dark-theme] .cc-browser-live-pill { background: rgba(20, 184, 166, .18); color: #5eead4; border-color: rgba(45, 212, 191, .32); }
.cc-browser-live-pill[data-live="0"] { background: rgba(148, 163, 184, .16); color: #64748b; border-color: rgba(148, 163, 184, .26); }
[data-ds-dark-theme] .cc-browser-live-pill[data-live="0"] { color: #94a3b8; }

.cc-browser-seg {
	display: inline-flex; padding: 2px; border-radius: 99px; gap: 2px; margin-left: auto;
	background: rgba(15, 23, 42, .06); border: 1px solid rgba(15, 23, 42, .06);
}
[data-ds-dark-theme] .cc-browser-seg { background: rgba(255, 255, 255, .06); border-color: rgba(255, 255, 255, .08); }
.cc-browser-seg button {
	padding: 3px 9px; border-radius: 99px; border: 0; background: transparent; cursor: pointer;
	font-size: 11.5px; color: inherit; opacity: .72; transition: all .15s; white-space: nowrap;
}
.cc-browser-seg button[data-on="1"] {
	opacity: 1; font-weight: 600; background: #fff; color: #0e7490;
	box-shadow: 0 2px 6px -2px rgba(15, 23, 42, .16);
}
[data-ds-dark-theme] .cc-browser-seg button[data-on="1"] {
	background: rgba(20, 184, 166, .24); color: #99f6e4; box-shadow: none;
}

.cc-browser-iconbtn {
	display: inline-flex; align-items: center; justify-content: center; width: 28px; height: 28px;
	border-radius: 8px; border: 1px solid transparent; background: transparent; color: inherit;
	cursor: pointer; flex: none; opacity: .78; transition: background .14s, opacity .14s;
}
.cc-browser-iconbtn:hover:not(:disabled) { background: rgba(15, 23, 42, .07); opacity: 1; }
[data-ds-dark-theme] .cc-browser-iconbtn:hover:not(:disabled) { background: rgba(255, 255, 255, .10); }
.cc-browser-iconbtn:disabled { opacity: .34; cursor: not-allowed; }

.cc-browser-select, .cc-browser-url {
	height: 28px; border-radius: 8px; font-size: 12px; color: inherit; outline: none;
	border: 1px solid rgba(15, 23, 42, .12); background: rgba(255, 255, 255, .74);
	padding: 0 8px; box-sizing: border-box;
}
[data-ds-dark-theme] .cc-browser-select, [data-ds-dark-theme] .cc-browser-url {
	border-color: rgba(255, 255, 255, .12); background: rgba(255, 255, 255, .06);
}
.cc-browser-select { max-width: 148px; flex: none; }
.cc-browser-url { flex: 1; min-width: 0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.cc-browser-url:focus { border-color: rgba(20, 163, 168, .65); box-shadow: 0 0 0 2px rgba(20, 163, 168, .16); }

.cc-browser-stage {
	position: relative; flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center;
	background: #0d1017; overflow: hidden;
}
.cc-browser-canvas {
	display: block; max-width: 100%; max-height: 100%; width: auto; height: auto;
	outline: none; cursor: default; touch-action: none;
	box-shadow: 0 12px 36px -12px rgba(0, 0, 0, .55);
}
.cc-browser-canvas:focus { box-shadow: 0 0 0 2px rgba(45, 212, 191, .6), 0 12px 36px -12px rgba(0, 0, 0, .6); }
.cc-browser-iframe { width: 100%; height: 100%; border: 0; background: #0d1017; }

.cc-browser-empty {
	display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
	padding: 24px; text-align: center; max-width: 340px; color: #cbd5e1;
}
.cc-browser-empty h4 { margin: 0; font-size: 14px; font-weight: 600; color: #f8fafc; }
.cc-browser-empty p { margin: 0; font-size: 12.5px; line-height: 1.55; opacity: .78; }
.cc-browser-quickform { display: flex; width: 100%; gap: 6px; margin-top: 4px; }
.cc-browser-quickform input {
	flex: 1; min-width: 0; height: 32px; padding: 0 10px; border-radius: 9px; font-size: 12.5px;
	border: 1px solid rgba(255, 255, 255, .18); background: rgba(255, 255, 255, .08); color: #fff; outline: none;
}
.cc-browser-quickform button {
	height: 32px; padding: 0 12px; border-radius: 9px; border: 0; cursor: pointer; font-size: 12px; font-weight: 600;
	background: linear-gradient(135deg, #14a3a8, #3b82f6); color: #fff; white-space: nowrap;
}

.cc-browser-foot {
	display: flex; align-items: center; justify-content: space-between; gap: 8px;
	padding: 6px 12px; font-size: 11.5px; flex: none;
	border-top: 1px solid rgba(15, 23, 42, .08); background: rgba(255, 255, 255, .48); color: #526072;
}
[data-ds-dark-theme] .cc-browser-foot {
	border-top-color: rgba(255, 255, 255, .08); background: rgba(255, 255, 255, .03); color: #94a3b8;
}
.cc-browser-foot-btn {
	border: 1px solid rgba(15, 23, 42, .12); background: transparent; color: inherit;
	border-radius: 7px; padding: 2px 8px; font-size: 11px; cursor: pointer; white-space: nowrap;
}
[data-ds-dark-theme] .cc-browser-foot-btn { border-color: rgba(255, 255, 255, .14); }
.cc-browser-foot-btn:hover { border-color: rgba(20, 184, 166, .55); color: #14b8a6; }

@media (max-width: 899px) {
	html[data-cc-browser-open="1"]:not([data-cc-browser-fs="1"]) #root {
		position: fixed !important;
		top: var(--cc-browser-h, 46dvh) !important;
		left: 0 !important;
		right: 0 !important;
		bottom: 0 !important;
		width: 100vw !important;
		max-width: 100vw !important;
		height: calc(var(--cc-vvh, 100dvh) - var(--cc-browser-h, 46dvh)) !important;
		transition: top .16s cubic-bezier(.22, 1, .36, 1), height .16s cubic-bezier(.22, 1, .36, 1);
	}
	html[data-cc-browser-open="1"][data-cc-browser-dragging="1"] #root,
	html[data-cc-browser-open="1"][data-cc-browser-dragging="1"] .cc-browser-pane,
	html[data-cc-keyboard] #root,
	html[data-cc-keyboard] .cc-browser-pane {
		transition: none !important;
	}
	html[data-cc-browser-open="1"][data-cc-browser-dragging="1"] #root,
	html[data-cc-browser-open="1"][data-cc-browser-dragging="1"] .cc-browser-pane {
		user-select: none !important;
	}
	html[data-cc-browser-open="1"][data-cc-browser-dragging="1"] :is(.cc-browser-iframe, .cc-browser-canvas) {
		pointer-events: none !important;
	}
	.cc-browser-pane {
		top: 0; left: 0; right: 0; bottom: auto;
		width: 100vw !important;
		height: var(--cc-browser-h, 46dvh);
		z-index: 44;
		border-left: 0;
		border-bottom: 1px solid rgba(20, 163, 168, .26);
		box-shadow: 0 8px 22px -12px rgba(15, 23, 42, .22);
		backdrop-filter: none !important;
		-webkit-backdrop-filter: none !important;
		background: #f5f9fc;
		padding-top: env(safe-area-inset-top, 0px);
		transition: height .16s cubic-bezier(.22, 1, .36, 1);
	}
	[data-ds-dark-theme] .cc-browser-pane {
		background: #10131b;
		border-bottom-color: rgba(92, 225, 230, .22);
		box-shadow: 0 12px 28px -12px rgba(0, 0, 0, .65);
	}
	.cc-browser-foot { padding-bottom: 14px; }
	.cc-browser-resizer {
		top: auto; left: 0; right: 0; bottom: 0;
		width: 100%; height: 14px;
		cursor: row-resize;
		touch-action: none;
	}
	.cc-browser-resizer::after {
		top: 5px; left: 50%; transform: translateX(-50%);
		width: 56px; height: 4px;
	}
	.cc-browser-resizer:hover::after, html[data-cc-browser-dragging="1"] .cc-browser-resizer::after {
		width: 88px; height: 5px;
	}
	html[data-cc-browser-fs="1"] .cc-browser-pane {
		bottom: 0;
		height: var(--cc-vvh, 100dvh) !important;
		z-index: 62;
		border-bottom: 0;
		padding-bottom: env(safe-area-inset-bottom, 0px);
	}
	html[data-cc-browser-fs="1"] .cc-browser-foot { padding-bottom: 6px; }
	html[data-cc-browser-fs="1"] .cc-browser-resizer { display: none; }
}
`;

		/** Parse a summary timestamp (number or ISO string) into epoch ms, or NaN. */
		function toTime(value) {
			if (typeof value === "number") return value;
			if (typeof value === "string") return Date.parse(value);
			return Number.NaN;
		}

		/** 这个 Worker 是不是 focusId 派出来的（含 Worker 再派的 Worker）。 */
		function descendsFrom(summary, focusId, byId) {
			let parent = summary?.parentId;
			for (let depth = 0; parent != null && depth < 8; depth++) {
				if (parent === focusId) return true;
				parent = byId?.[parent]?.parentId;
			}
			return false;
		}

		/**
		 * "self:children" — 只看 focusId 这一个会话：它自己在不在跑，它派出去的 Worker 有几个在跑。
		 * 模块会话在跑不算主会话在跑（以前把所有会话都算进来，NAS 一跑，左上角和主会话的 Pod 也跟着动）。
		 * 返回原始值，无关会话变化不会触发重画。
		 */
		function activitySignature(byId, focusId) {
			if (focusId == null) return "false:0";
			let children = 0;
			for (const summary of Object.values(byId ?? {})) {
				if (summary?.running === true && summary.origin === "subagent" && descendsFrom(summary, focusId, byId)) children += 1;
			}
			return `${byId?.[focusId]?.running === true}:${children}`;
		}

		/** 主会话：置顶且名为「Pod」的那个（服务端指定，多端同步）；还没指定时退回最近更新的非模块会话。 */
		function pickRouterId(byId) {
			let designated = null;
			let designatedTime = Number.NEGATIVE_INFINITY;
			let best = null;
			let bestTime = Number.NEGATIVE_INFINITY;
			for (const [id, summary] of Object.entries(byId ?? {})) {
				if (summary == null || summary.origin === "subagent" || summary.blank === true || archivedSessions.has(id)) continue;
				const time = toTime(summary.updatedAt ?? summary.createdAt);
				const rank = Number.isFinite(time) ? time : 0;
				if (pinnedSessions.has(id)) {
					if (moduleNameOf(summary) === MAIN_TITLE && rank >= designatedTime) {
						designated = id;
						designatedTime = rank;
					}
					continue;
				}
				if (rank >= bestTime) {
					best = id;
					bestTime = rank;
				}
			}
			return designated ?? best;
		}

		/**
		 * Router state: dispatch briefly when a Worker starts, thinking while anything runs.
		 * With `withDone`, flash "done" when the current reply and all helpers finish.
		 * Returns [state, pulse]; pulse changes on every flash so one-shot animations can restart.
		 */
		/** scope："router" 只看主会话（Pod 字形用）；"current" 看当前打开的会话（吉祥物用，在模块里就跟着模块动）。 */
		function useRouterStatus(useSessions, withDone, scope = "router") {
			const signature = typeof useSessions === "function" ? useSessions((state) => {
				const focusId = scope === "current" ? (mainViewSessionId(state.byId) ?? pickRouterId(state.byId)) : pickRouterId(state.byId);
				return `${activitySignature(state.byId, focusId)}:${geminiOwnerOf(focusId, state.byId) ?? ""}:${museVisible(focusId, state.byId) ? 1 : 0}`;
			}) : "false:0::0";
			const [routerFlag, childText, owner, showMuse] = signature.split(":");
			// 派出去的 Gemini / Muse 和 Worker 一样算「有帮手在跑」
			const children = (Number(childText) || 0) + geminiBusyCount(owner || null, useGeminiTasks(null)) + museBusyCount(showMuse === "1", useMuseTasks(null));
			const busy = routerFlag === "true" || children > 0;
			const previous = useRef({ children, busy });
			const [flash, setFlash] = useState({ kind: null, key: 0 });
			useEffect(() => {
				if (children > previous.current.children) setFlash((f) => ({ kind: "dispatch", key: f.key + 1 }));
				else if (withDone && previous.current.busy && !busy) setFlash((f) => ({ kind: "done", key: f.key + 1 }));
				else if (busy) setFlash((f) => f.kind === "done" ? { kind: null, key: f.key + 1 } : f);
				previous.current = { children, busy };
			}, [children, withDone, busy]);
			useEffect(() => {
				if (flash.kind === null) return void 0;
				const timer = setTimeout(() => setFlash((f) => ({ ...f, kind: null })), flash.kind === "done" ? DONE_FLASH_MS : DISPATCH_FLASH_MS);
				return () => clearTimeout(timer);
			}, [flash.key]);
			if (flash.kind !== null) return [flash.kind, flash.key];
			return [busy ? "thinking" : "idle", flash.key];
		}

		function useRouterState(useSessions) {
			return useRouterStatus(useSessions, false, "current")[0];
		}

		/** 读原生上下文按钮的 aria-label（「上下文已用 N%」）；按钮被隐藏但仍在页面里照常更新。 */
		function useContextPercent() {
			const [percent, setPercent] = useState(null);
			useEffect(() => {
				// MutationObserver 本身按批回调；读一次只是一次查询，值不变时 setState 不触发渲染。
				// 不用 requestAnimationFrame 合并：页面在后台时 rAF 暂停，角标会停在旧值。
				const read = () => {
					const label = document.querySelector(`[data-composer-dock] ${NATIVE.context}`)?.getAttribute("aria-label") ?? "";
					const match = label.match(/(\d+(?:\.\d+)?)\s*%/);
					const next = match ? Number(match[1]) : null;
					setPercent((prev) => prev === next ? prev : next);
				};
				read();
				const observer = new MutationObserver(read);
				observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-label"] });
				return () => observer.disconnect();
			}, []);
			return percent;
		}

		/** Pod 字形（64 网格）：大圆 Router，两个小圆 Worker；bud 是派发时分出的新小圆。 */
		function PodGlyph({ state, pulse, size, brand }) {
			const oneShot = state === "dispatch" || state === "done";
			return h("svg", {
				key: oneShot ? `${state}-${pulse}` : "steady",
				className: "cc-pod",
				viewBox: "0 0 64 64", width: size, height: size,
				"data-cc-state": state, role: "img", "aria-label": "Pod"
			},
			brand ? h("defs", null,
				h("linearGradient", { id: "cc-pod-brand-grad", x1: "100%", y1: "0%", x2: "0%", y2: "100%" },
					h("stop", { offset: "0%", stopColor: "var(--cc-brand-g1, rgba(56, 128, 255, .82))" }),
					h("stop", { offset: "100%", stopColor: "var(--cc-brand-g2, rgba(34, 92, 255, .92))" }))) : null,
			h("circle", { className: "cc-pod-bud", cx: 24, cy: 37, r: 5 }),
			h("circle", { className: "cc-pod-core", cx: 24, cy: 37, r: 18 }),
			h("g", { className: "cc-pod-sats" },
				h("circle", { className: "cc-pod-s1", cx: 48, cy: 17, r: 8 }),
				h("circle", { className: "cc-pod-s2", cx: 53, cy: 39, r: 4.5 })));
		}

		function Mascot({ state, height, className, interactive = false, oopsKey }) {
			const [view, setView] = useState(() => initialMascot(state));
			const lastOops = useRef(oopsKey);
			const transition = (action) => setView((current) => mascotTransition(current, action));

			useEffect(() => {
				if (interactive) transition({ type: "status", status: state });
			}, [interactive, state]);
			useEffect(() => {
				if (interactive && oopsKey !== lastOops.current) transition({ type: "error" });
				lastOops.current = oopsKey;
			}, [interactive, oopsKey]);
			useEffect(() => {
				const duration = MASCOT_POSE_MS[view.pose];
				if (!interactive || duration === void 0) return;
				const timer = setTimeout(() => {
					setView((current) => current === view ? mascotTransition(current, { type: "timeout", pose: view.pose }) : current);
				}, duration);
				return () => clearTimeout(timer);
			}, [interactive, view]);
			useEffect(() => {
				if (!interactive || (view.pose !== "idle" && view.pose !== "sleep")) return;
				let timer;
				const activity = () => {
					clearTimeout(timer);
					if (view.pose === "sleep") {
						if (!document.hidden) transition({ type: "activity" });
					} else if (!document.hidden) {
						timer = setTimeout(() => transition({ type: "sleep" }), MASCOT_SLEEP_MS);
					}
				};
				for (const name of ["pointerdown", "keydown"]) window.addEventListener(name, activity, true);
				document.addEventListener("visibilitychange", activity);
				if (view.pose === "idle") activity();
				return () => {
					clearTimeout(timer);
					for (const name of ["pointerdown", "keydown"]) window.removeEventListener(name, activity, true);
					document.removeEventListener("visibilitychange", activity);
				};
			}, [interactive, view.pose]);

			const pose = interactive ? view.pose : mascotPoseForStatus(state);
			const sprite = MASCOT_SPRITE_FOR_POSE[pose];
			const sprites = interactive ? Object.keys(MASCOT_SPRITES) : ["idle", "waiting", "running"];
			const width = Math.round(height * MASCOT_FRAME_ASPECT);
			const input = interactive ? { type: "button", onClick: () => transition({ type: "click", now: Date.now() }) } : { role: "img" };
			return h(interactive ? "button" : "span", {
				...input,
				className: `cc-mascot${className ? ` ${className}` : ""}`,
				"data-cc-state": pose,
				"aria-label": "星铃",
				style: { height, width, "--sprite-width": `${width}px` }
			}, sprites.map((key) => h("span", {
				key, className: "cc-sprite", "data-sprite": key, "data-active": key === sprite ? "" : void 0,
				"aria-hidden": true,
				style: {
					backgroundImage: `url(${ASSETS[`xingling-sprite-${key}`]})`,
					"--sprite-frames": MASCOT_SPRITES[key].frames,
					"--sprite-duration": `${MASCOT_SPRITES[key].ms}ms`
				}
			})));
		}

		// ---- 品牌菜单（代替「点 logo 即新建会话」） ----
		const menuStore = { anchor: null, listeners: new Set() };
		function setMenuAnchor(anchor) {
			menuStore.anchor = anchor;
			for (const listener of menuStore.listeners) listener();
		}
		function useMenuAnchor() {
			const [anchor, setAnchor] = useState(menuStore.anchor);
			useEffect(() => {
				const listener = () => setAnchor(menuStore.anchor);
				menuStore.listeners.add(listener);
				return () => menuStore.listeners.delete(listener);
			}, []);
			return anchor;
		}

		/** Toggle the brand menu. 侧栏收起时 Pod 嵌在「打开侧边栏」按钮里，这里拦下冒泡，点 Pod 只开菜单不展开侧栏。 */
		function onBrandClick(event) {
			const target = event.currentTarget;
			event.preventDefault();
			event.stopPropagation();
			setMenuAnchor(menuStore.anchor === null ? target : null);
		}

		const CHEVRON_ICON = h("svg", { className: "cc-chevron", width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M6 3.5l4.5 4.5L6 12.5" }));
		const CHECK_ICON = h("svg", { className: "cc-check", width: 14, height: 14, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true }, h("path", { d: "M3.5 8.5l3 3 6-7" }));
		/** 下拉菜单：items 为 { label, hint?, disabled?, checked?, onSelect }（带 checked 的是单选项）、{ head: 元素 } 或 "sep"；align 为 "right" 时右对齐锚点，placement 为 "up" 时向上弹出。 */
		function PopMenu({ anchor, onClose, items, align, placement, className, fitViewport }) {
			const menuRef = useRef(null);
			useEffect(() => {
				if (anchor === null) return void 0;
				const close = (event) => {
					if (event.type === "keydown" && event.key !== "Escape") return;
					if (event.type === "pointerdown" && (menuRef.current?.contains(event.target) || anchor.contains(event.target))) return;
					onClose();
				};
				document.addEventListener("pointerdown", close, true);
				document.addEventListener("keydown", close, true);
				return () => {
					document.removeEventListener("pointerdown", close, true);
					document.removeEventListener("keydown", close, true);
				};
			}, [anchor, onClose]);
			if (anchor === null || !anchor.isConnected) return null;
			const rect = anchor.getBoundingClientRect();
			const style = placement === "up"
				? { left: rect.left, bottom: window.innerHeight - rect.top + 8 }
				: align === "right" ? { right: window.innerWidth - rect.right, top: rect.bottom + 8 } : { left: rect.left, top: rect.bottom + 8 };
			// 宠物菜单在矮屏首页也有七项：从锚点往下算剩余高度，让末项可滚动到。
			if (fitViewport) style.maxHeight = Math.max(0, window.innerHeight - rect.bottom - 24);
			// portal 里的 React 事件仍沿组件树冒泡到宿主按钮（品牌按钮的 onClick 会新建会话），必须在菜单根上拦住。
			const stop = (event) => event.stopPropagation();
			return ReactDOM.createPortal(h("div", { ref: menuRef, className: className ? `cc-menu ${className}` : "cc-menu", role: "menu", style, onClick: stop, onPointerDown: stop, onKeyDown: stop },
				items.map((item, index) => item === "sep"
					? h("div", { key: `sep-${index}`, className: "cc-menu-sep", role: "separator" })
					: h("button", {
						key: item.label,
						role: item.checked === undefined ? "menuitem" : "menuitemradio",
						"aria-checked": item.checked === undefined ? undefined : item.checked,
						className: item.icon ? "cc-menu-iconic" : item.checked !== undefined ? "cc-menu-radio" : item.submenu ? "cc-menu-sub" : undefined,
						"aria-haspopup": item.submenu ? "menu" : undefined,
						disabled: item.disabled === true,
						onClick: () => {
							if (item.keepOpen !== true) onClose();
							item.onSelect();
						}
					}, item.icon ?? (item.checked !== undefined ? CHECK_ICON : null), h("span", null, item.label), item.hint ? h("small", null, item.hint) : null, item.submenu ? CHEVRON_ICON : null))), document.body);
		}

		/** 代理点击：打开一个被隐藏的原生菜单按钮，再点其中以 text 开头的菜单项（dsh 没有公开对应接口时用）。 */
		const PROXY_TRIES = 20;
		const PROXY_STEP_MS = 25;
		function proxyMenuItem(trigger, texts) {
			if (trigger === null || trigger === undefined) return;
			trigger.click();
			let tries = 0;
			const pick = () => {
				const item = [...document.querySelectorAll('[role="menu"] [role^="menuitem"]')].find((el) => texts.some((text) => (el.textContent ?? "").trim().startsWith(text)));
				if (item !== undefined) item.click();
				else if (++tries < PROXY_TRIES) setTimeout(pick, PROXY_STEP_MS);
			};
			setTimeout(pick, 0);
		}

		/**
		 * 原生「全局面板」（插件、自动化任务，以及插件加的面板，比如邮件工作台）被 Pod 隐藏了，这里按它现有的按钮逐个列出来，
		 * 点菜单项就点对应的原生按钮。以后插件再加面板也会自动出现。找不到原生按钮时退回固定的两项。
		 */
		function panelItems(openPanel) {
			// 带 aria-haspopup 的是原生「更多」（浏览/创建插件的小菜单），不是面板，不列
			const rows = [...document.querySelectorAll(`${NATIVE.panels} button[aria-label]:not([aria-haspopup])`)];
			if (rows.length === 0) {
				return [
					{ label: "插件", onSelect: () => openPanel("plugins") },
					{ label: "自动化任务", onSelect: () => openPanel("schedules") }
				];
			}
			return rows.map((row) => ({ label: row.getAttribute("aria-label"), onSelect: () => row.click() }));
		}

		const closeBrandMenu = () => setMenuAnchor(null);
		function BrandMenu({ routerId, modules, openRouter, openModule, startFresh, openPanel, openSettings, expandSidebar }) {
			const anchor = useMenuAnchor();
			const collapsed = anchor !== null && document.querySelector('[data-sidebar-collapsed="true"]') !== null;
			// 桌面上侧栏收起后，Pod 占了原生「打开侧边栏」按钮的位置，所以菜单里要给一个展开入口；手机上侧栏本来就收着，不给
			const canExpand = collapsed && matchMedia(EXPAND_MIN_WIDTH).matches;
			// 侧栏收起时（手机上一直是收起的）菜单里也列模块，作为它们的入口
			const showModules = collapsed && modules.length > 0;
			const moduleItems = showModules ? ["sep", ...modules.map((entry) => ({
				label: entry.name, hint: entry.desc ?? undefined, onSelect: () => openModule(entry),
				icon: h(SessionAvatar, { id: entry.name, isRouter: false, running: entry.summary?.running === true })
			}))] : [];
			return h(PopMenu, {
				anchor,
				onClose: closeBrandMenu,
				items: [
					{ label: "回到主会话", disabled: routerId === null, onSelect: () => openRouter(routerId) },
					{ label: "换新会话…", onSelect: startFresh },
					...moduleItems,
					"sep",
					...(canExpand ? [{ label: "展开侧边栏", onSelect: expandSidebar }] : []),
					...panelItems(openPanel),
					{ label: "设置", onSelect: openSettings }
				]
			});
		}

		/** 右上「···」：收纳本会话头部的原生入口（对话/轨迹、提醒、右侧栏、下载日志），点开时现查现列。 */
		function headerItems(button) {
			const header = button?.closest('[data-slot="conversation.session.header"]') ?? null;
			if (header === null) return [];
			const tabs = [...header.querySelectorAll('[data-conversation-tabs] [role="tab"]')]
				.filter((tab) => (tab.textContent ?? "").trim() !== "")
				.map((tab) => {
					const selected = tab.getAttribute("aria-selected") === "true";
					return { label: tab.textContent.trim(), hint: selected ? "当前视图" : undefined, disabled: selected, onSelect: () => tab.click() };
				});
			const others = [];
			const reminder = header.querySelector("[data-schedule-reminder-entry]");
			if (reminder !== null) others.push({ label: reminder.getAttribute("aria-label") ?? "提醒", onSelect: () => reminder.click() });
			const expand = header.querySelector("[data-sidebar-right-expand]");
			if (expand !== null) others.push({ label: "打开右侧栏", onSelect: () => expand.click() });
			const moreOps = header.querySelector(`[data-slot="conversation.session.header.utilities"] ${NATIVE.moreOps}, [class*="_headerUtilities"] [class*="_headerMenuButton"], [class*="_headerUtilities"] [data-slot="contextMenu.button"] button`);
			if (moreOps !== null) others.push({ label: "下载 Session 日志", onSelect: () => proxyMenuItem(moreOps, TEXT.downloadLog) });
			return tabs.length > 0 && others.length > 0 ? [...tabs, "sep", ...others] : [...tabs, ...others];
		}

		/** sessions 服务没暴露 rename 时，直接调网关的 session/rename。 */
		async function renameViaGateway(sessionId, title) {
			const response = await fetch("/api/session/rename", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ type: "client-request", rpcId: `pod-rename-${Date.now()}`, method: "session/rename", payload: { args: { request: { sessionId, title } } } })
			});
			const body = await response.json();
			if (body?.result?.ok !== true) throw new Error(body?.result?.error?.message ?? "session/rename failed");
		}

		/** 问一个模块名：一个身份，不超过 MODULE_NAME_MAX 个字。取消返回 null。 */
		function askModuleName(current) {
			let suggestion = Array.from(current ?? "").length <= MODULE_NAME_MAX ? current ?? "" : "";
			let note = "";
			for (;;) {
				const answer = window.prompt(`${note}给这个模块起个身份名（不超过 ${MODULE_NAME_MAX} 个字），比如「运维值班」「记忆管家」`, suggestion);
				if (answer === null) return null;
				const name = answer.trim();
				const length = Array.from(name).length;
				if (length > 0 && length <= MODULE_NAME_MAX) return name;
				suggestion = name;
				note = length === 0 ? "名字不能为空。" : `「${name}」有 ${length} 个字，长了点。`;
			}
		}

		/** 「···」里的模块项：主会话和 Worker 会话不能设为模块；已是模块的可以换新会话（上下文快满时用）。 */
		function moduleItems(sessionId, summary, byId, setModule, unsetModule, renewModule) {
			if (sessionId === void 0 || summary == null || summary.blank === true || summary.origin === "subagent") return [];
			if (pickRouterId(byId) === sessionId) return [];
			if (pinnedSessions.has(sessionId)) return [
				{ label: "换新会话…", hint: "规则和记录都在文件里，不会丢", onSelect: () => renewModule(sessionId, moduleNameOf(summary), summary.cwd, byId) },
				{ label: "移出模块", hint: "回到普通会话", onSelect: () => unsetModule(sessionId) }
			];
			return [{
				label: "设为模块…", hint: "只放常用、专职的会话",
				onSelect: () => {
					const name = askModuleName(summary.displayTitle ?? summary.title);
					if (name !== null) setModule(sessionId, name);
				}
			}];
		}

		function useIsMobile() {
			const [mobile, setMobile] = useState(() => typeof matchMedia === "function" && matchMedia("(max-width: 767px)").matches);
			useEffect(() => {
				if (typeof matchMedia !== "function") return void 0;
				const mq = matchMedia("(max-width: 767px)");
				const sync = () => setMobile(mq.matches);
				mq.addEventListener("change", sync);
				return () => mq.removeEventListener("change", sync);
			}, []);
			return mobile;
		}

		function useSidebarCollapsed() {
			const [collapsed, setCollapsed] = useState(() => typeof document !== "undefined" && document.querySelector('[data-sidebar-collapsed="true"]') !== null);
			useEffect(() => {
				const check = () => setCollapsed(document.querySelector('[data-sidebar-collapsed="true"]') !== null);
				check();
				const observer = new MutationObserver(check);
				observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["data-sidebar-collapsed"] });
				return () => observer.disconnect();
			}, []);
			return collapsed;
		}

		// ---- Pod 融合浏览器分屏（纯净实时接管 + 完整官方控制台双视图） ----
		const BROWSER_WIDTH_KEY = "dsh-pod-ui:browser-width";
		const BROWSER_MODE_KEY = "dsh-pod-ui:browser-mode";
		const BROWSER_URL_KEY = "dsh-pod-ui:browser-url";
		const BROWSER_KEY_MAP = {
			Enter: { text: "\r", keyCode: 13 },
			Tab: { text: "\t", keyCode: 9 },
			Backspace: { text: "\b", keyCode: 8 },
			Escape: { keyCode: 27 },
			Delete: { keyCode: 46 },
			ArrowLeft: { keyCode: 37 },
			ArrowUp: { keyCode: 38 },
			ArrowRight: { keyCode: 39 },
			ArrowDown: { keyCode: 40 },
			Home: { keyCode: 36 },
			End: { keyCode: 35 },
			PageUp: { keyCode: 33 },
			PageDown: { keyCode: 34 },
			" ": { text: " ", keyCode: 32 }
		};

		function readStoredNumber(key, fallback, min, max) {
			try {
				const raw = Number(localStorage.getItem(key));
				return Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : fallback;
			} catch { return fallback; }
		}
		function readStoredString(key, fallback) {
			try {
				const raw = localStorage.getItem(key);
				return typeof raw === "string" ? raw : fallback;
			} catch { return fallback; }
		}

		function browserModifiers(e) {
			return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
		}
		function browserKeyCode(e) {
			const mapped = BROWSER_KEY_MAP[e.key]?.keyCode;
			if (mapped) return mapped;
			const code = e.code || "";
			if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
			if (/^Digit[0-9]$/.test(code)) return 48 + Number(code[5]);
			if (/^F([1-9]|1[0-2])$/.test(code)) return 111 + Number(code.slice(1));
			return e.keyCode || 0;
		}
		function buildBrowserStreamWsUrl(baseUrl, port) {
			if (!baseUrl || !Number.isInteger(port) || port < 1 || port > 65535) return "";
			try {
				const u = new URL(baseUrl);
				const wsProto = u.protocol === "https:" ? "wss:" : "ws:";
				return `${wsProto}//${u.host}/api/session/${port}/stream`;
			} catch { return ""; }
		}

		const BROWSER_HEIGHT_KEY = "cc-browser-height";

		const browserPanelStore = (() => {
			const defaultWidth = () => {
				const vw = typeof innerWidth === "number" ? innerWidth : 1440;
				return Math.max(460, Math.min(860, Math.round(vw * 0.46)));
			};
			const clampWidth = (raw) => {
				const vw = typeof innerWidth === "number" ? innerWidth : 1440;
				const maxW = Math.max(360, Math.min(Math.round(vw * 0.72), vw - 360));
				return Math.max(360, Math.min(maxW, Math.round(raw)));
			};
			const defaultHeight = () => {
				const vh = typeof innerHeight === "number" ? innerHeight : 900;
				return Math.max(260, Math.min(620, Math.round(vh * 0.46)));
			};
			const clampHeight = (raw) => {
				const vh = typeof innerHeight === "number" ? innerHeight : 900;
				const maxH = Math.max(260, Math.min(Math.round(vh * 0.76), vh - 220));
				return Math.max(220, Math.min(maxH, Math.round(raw)));
			};
			let state = {
				open: false,
				mode: readStoredString(BROWSER_MODE_KEY, "pure") === "full" ? "full" : "pure",
				width: clampWidth(readStoredNumber(BROWSER_WIDTH_KEY, defaultWidth(), 360, 2000)),
				height: clampHeight(readStoredNumber(BROWSER_HEIGHT_KEY, defaultHeight(), 220, 1600)),
				mobileFull: false,
				available: false,
				browserUrl: "",
				customUrl: readStoredString(BROWSER_URL_KEY, ""),
				sessions: [],
				activePort: null,
				loading: false
			};
			const listeners = new Set();
			let pollTimer = null;
			let started = false;
			let inFlight = false;
			let layoutNotifyRaf = 0;

			const emit = () => {
				for (const fn of listeners) fn();
			};
			const notifyLayout = () => {
				if (layoutNotifyRaf) return;
				layoutNotifyRaf = requestAnimationFrame(() => {
					layoutNotifyRaf = 0;
					window.dispatchEvent(new Event("resize"));
				});
			};
			const syncDom = () => {
				const root = document.documentElement;
				if (state.open) {
					root.dataset.ccBrowserOpen = "1";
					root.style.setProperty("--cc-browser-w", `${clampWidth(state.width)}px`);
					root.style.setProperty("--cc-browser-h", `${clampHeight(state.height)}px`);
					if (state.mobileFull) root.dataset.ccBrowserFs = "1";
					else delete root.dataset.ccBrowserFs;
				} else {
					delete root.dataset.ccBrowserOpen;
					delete root.dataset.ccBrowserFs;
				}
			};
			const patch = (next, relayout = false) => {
				state = { ...state, ...next };
				syncDom();
				emit();
				if (relayout) notifyLayout();
			};

			const refresh = async () => {
				if (inFlight) return;
				inFlight = true;
				try {
					const res = await fetch(POD_BROWSER_STATUS_ROUTE, { credentials: "same-origin", headers: { Accept: "application/json" } });
					if (!res.ok) return;
					const data = await res.json();
					const sessions = Array.isArray(data?.sessions) ? data.sessions : [];
					const currentStillLive = sessions.some((s) => s.port === state.activePort);
					patch({
						available: Boolean(data?.available),
						browserUrl: typeof data?.browserUrl === "string" ? data.browserUrl : state.browserUrl,
						sessions,
						activePort: currentStillLive ? state.activePort : (sessions[0]?.port ?? null)
					});
				} catch {
					// 静默忽略网络抖动
				} finally {
					inFlight = false;
				}
			};

			const schedulePoll = () => {
				clearTimeout(pollTimer);
				pollTimer = setTimeout(async () => {
					if (!document.hidden) await refresh();
					schedulePoll();
				}, state.open ? 4000 : 12000);
			};

			const ensureStarted = () => {
				if (started) return;
				started = true;
				syncDom();
				refresh();
				schedulePoll();
				document.addEventListener("visibilitychange", () => {
					if (!document.hidden) refresh();
				});
				window.addEventListener("resize", () => {
					if (state.open && !document.documentElement.dataset.ccBrowserDragging && !document.documentElement.hasAttribute("data-cc-keyboard")) {
						syncDom();
					}
				});
			};

			return {
				subscribe(fn) {
					ensureStarted();
					listeners.add(fn);
					return () => listeners.delete(fn);
				},
				get() { return state; },
				refresh,
				setOpen(open) {
					patch({ open: Boolean(open), ...(open ? {} : { mobileFull: false }) }, true);
					if (open) refresh();
					schedulePoll();
				},
				toggle() {
					this.setOpen(!state.open);
				},
				setMode(mode) {
					const clean = mode === "full" ? "full" : "pure";
					try { localStorage.setItem(BROWSER_MODE_KEY, clean); } catch { /* ignore */ }
					patch({ mode: clean });
				},
				previewWidth(width) {
					const clamped = clampWidth(width);
					document.documentElement.style.setProperty("--cc-browser-w", `${clamped}px`);
					return clamped;
				},
				setWidth(width) {
					const clamped = clampWidth(width);
					try { localStorage.setItem(BROWSER_WIDTH_KEY, String(clamped)); } catch { /* ignore */ }
					patch({ width: clamped }, true);
				},
				previewHeight(height) {
					const clamped = clampHeight(height);
					document.documentElement.style.setProperty("--cc-browser-h", `${clamped}px`);
					return clamped;
				},
				setHeight(height) {
					const clamped = clampHeight(height);
					try { localStorage.setItem(BROWSER_HEIGHT_KEY, String(clamped)); } catch { /* ignore */ }
					patch({ height: clamped }, true);
				},
				setMobileFull(full) {
					patch({ mobileFull: Boolean(full) }, true);
				},
				toggleMobileFull() {
					patch({ mobileFull: !state.mobileFull }, true);
				},
				setActivePort(port) {
					patch({ activePort: port });
				},
				setCustomUrl(url) {
					const clean = typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
					try {
						if (clean) localStorage.setItem(BROWSER_URL_KEY, clean);
						else localStorage.removeItem(BROWSER_URL_KEY);
					} catch { /* ignore */ }
					patch({ customUrl: clean });
				}
			};
		})();

		function useBrowserPanel() {
			return useSyncExternalStore(browserPanelStore.subscribe, browserPanelStore.get);
		}

		const BROWSER_ICON = h("svg", { width: 18, height: 18, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true },
			h("circle", { cx: 12, cy: 12, r: 9 }),
			h("path", { d: "M3.6 9h16.8M3.6 15h16.8" }),
			h("path", { d: "M12 3a13.5 13.5 0 0 1 0 18M12 3a13.5 13.5 0 0 0 0 18" }));

		function BrowserToggleButton() {
			const cfg = usePodConfig();
			const b = useBrowserPanel();
			const effectiveUrl = b.customUrl || b.browserUrl || cfg.browserUrl || "";
			if (!b.available && !effectiveUrl) return null;
			const liveCount = b.sessions.length;
			const label = b.open ? "收起实时浏览器" : (liveCount > 0 ? `打开实时浏览器（${liveCount} 个活跃会话）` : "打开实时浏览器");
			return h("button", {
				type: "button",
				className: "cc-header-more cc-browser-btn",
				"data-active": b.open ? "1" : "0",
				"aria-label": label,
				"aria-pressed": b.open,
				title: label,
				onClick: (event) => {
					event.stopPropagation();
					browserPanelStore.toggle();
				}
			},
				BROWSER_ICON,
				liveCount > 0 ? h("span", { className: "cc-browser-dot", "aria-hidden": true }) : null);
		}

		function BrowserSplitPane() {
			const cfg = usePodConfig();
			const b = useBrowserPanel();
			const effectiveUrl = b.customUrl || b.browserUrl || cfg.browserUrl || "";
			const activeSession = b.sessions.find((s) => s.port === b.activePort) ?? b.sessions[0] ?? null;
			const canvasRef = useRef(null);
			const stageRef = useRef(null);
			const wsRef = useRef(null);
			const frameDimsRef = useRef({ w: 1280, h: 720 });
			const frameSeqRef = useRef(0);
			const lastMoveRef = useRef(0);
			const draggingRef = useRef(false);
			const lastSyncedVpRef = useRef({ port: null, w: 0, h: 0 });
			const vpTimerRef = useRef(null);
			const [wsLive, setWsLive] = useState(false);
			const [hasFrame, setHasFrame] = useState(false);
			const [urlInput, setUrlInput] = useState("");
			const [quickUrl, setQuickUrl] = useState("https://");
			const [busy, setBusy] = useState(false);
			const [actionErr, setActionErr] = useState("");
			const [editingEndpoint, setEditingEndpoint] = useState(false);
			const [endpointDraft, setEndpointDraft] = useState("");
			const [iframeKey, setIframeKey] = useState(0);

			useEffect(() => {
				if (activeSession?.url) setUrlInput(activeSession.url);
			}, [activeSession?.port, activeSession?.url]);

			// 纯净接管模式：直连 agent-browser WebSocket 实时推流并转发鼠键/滚轮/中文输入法
			useEffect(() => {
				if (!b.open || b.mode !== "pure" || !activeSession?.port || !effectiveUrl) {
					setWsLive(false);
					setHasFrame(false);
					return void 0;
				}
				const wsUrl = buildBrowserStreamWsUrl(effectiveUrl, activeSession.port);
				if (!wsUrl) return void 0;

				let disposed = false;
				let retryTimer = null;
				let attempt = 0;

				const connect = () => {
					if (disposed) return;
					const ws = new WebSocket(wsUrl);
					wsRef.current = ws;
					ws.onopen = () => {
						if (disposed || wsRef.current !== ws) return;
						attempt = 0;
						setWsLive(true);
					};
					ws.onclose = () => {
						if (wsRef.current === ws) wsRef.current = null;
						if (disposed) return;
						setWsLive(false);
						const delay = Math.min(1200 * (2 ** attempt), 15000);
						attempt += 1;
						retryTimer = setTimeout(connect, delay);
					};
					ws.onerror = () => {
						try { ws.close(); } catch { /* ignore */ }
					};
					ws.onmessage = (event) => {
						if (disposed || typeof event.data !== "string") return;
						let msg;
						try { msg = JSON.parse(event.data); } catch { return; }
						if (msg.type === "frame" && typeof msg.data === "string") {
							const canvas = canvasRef.current;
							if (!canvas) return;
							const seq = ++frameSeqRef.current;
							const raw = atob(msg.data);
							const bytes = new Uint8Array(raw.length);
							for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
							createImageBitmap(new Blob([bytes], { type: "image/jpeg" })).then((bmp) => {
								if (disposed || seq !== frameSeqRef.current || !canvasRef.current) {
									bmp.close();
									return;
								}
								const dw = msg.metadata?.deviceWidth || bmp.width || 1280;
								const dh = msg.metadata?.deviceHeight || bmp.height || 720;
								frameDimsRef.current = { w: dw, h: dh };
								if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
									canvas.width = bmp.width;
									canvas.height = bmp.height;
								}
								const ctx2d = canvas.getContext("2d");
								if (ctx2d) ctx2d.drawImage(bmp, 0, 0);
								const stageEl = stageRef.current;
								if (stageEl && bmp.width > 0 && bmp.height > 0) {
									const sr = stageEl.getBoundingClientRect();
									if (sr.width > 0 && sr.height > 0) {
										if (sr.width / sr.height > bmp.width / bmp.height) {
											canvas.style.height = "100%";
											canvas.style.width = "auto";
										} else {
											canvas.style.width = "100%";
											canvas.style.height = "auto";
										}
									}
								}
								bmp.close();
								setHasFrame(true);
							}).catch(() => {});
						} else if (msg.type === "frame_clear") {
							setHasFrame(false);
						} else if (msg.type === "status") {
							setWsLive(Boolean(msg.connected));
						}
					};
				};
				connect();
				return () => {
					disposed = true;
					clearTimeout(retryTimer);
					if (wsRef.current) {
						try { wsRef.current.close(); } catch { /* ignore */ }
						wsRef.current = null;
					}
					setWsLive(false);
				};
			}, [b.open, b.mode, activeSession?.port, effectiveUrl]);

			const sendWs = useCallback((payload) => {
				const ws = wsRef.current;
				if (ws && ws.readyState === WebSocket.OPEN) {
					ws.send(JSON.stringify(payload));
				}
			}, []);

			const coordsOf = useCallback((event) => {
				const canvas = canvasRef.current;
				if (!canvas) return null;
				const rect = canvas.getBoundingClientRect();
				if (rect.width <= 0 || rect.height <= 0) return null;
				const { w, h: dh } = frameDimsRef.current;
				const x = Math.max(0, Math.min(w, Math.round(((event.clientX - rect.left) / rect.width) * w)));
				const y = Math.max(0, Math.min(dh, Math.round(((event.clientY - rect.top) / rect.height) * dh)));
				return { x, y };
			}, []);

			const sendMouse = useCallback((eventType, event) => {
				const pt = coordsOf(event);
				if (!pt) return;
				const btn = eventType === "mouseMoved"
					? (event.buttons & 1 ? "left" : event.buttons & 2 ? "right" : event.buttons & 4 ? "middle" : "none")
					: (event.button === 0 ? "left" : event.button === 1 ? "middle" : event.button === 2 ? "right" : "none");
				sendWs({
					type: "input_mouse",
					eventType,
					x: pt.x,
					y: pt.y,
					button: btn,
					buttons: event.buttons ?? 0,
					clickCount: eventType === "mousePressed" ? (event.detail || 1) : 0,
					modifiers: browserModifiers(event)
				});
			}, [coordsOf, sendWs]);

			const runAction = useCallback(async (action, extra = {}) => {
				setBusy(true);
				setActionErr("");
				try {
					const res = await fetch(POD_BROWSER_EXEC_ROUTE, {
						method: "POST",
						credentials: "same-origin",
						headers: { "Content-Type": "application/json", Accept: "application/json" },
						body: JSON.stringify({
							action,
							session: activeSession?.session || "",
							...extra
						})
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || data?.ok === false) {
						setActionErr(data?.error || "操作失败");
					} else {
						setTimeout(() => browserPanelStore.refresh(), 450);
					}
				} catch {
					setActionErr("请求失败");
				} finally {
					setBusy(false);
				}
			}, [activeSession?.session]);

			const cleanupResizeRef = useRef(null);

			const fitCanvasToStage = useCallback(() => {
				const canvas = canvasRef.current;
				const stageEl = stageRef.current;
				if (!canvas || !stageEl || canvas.width <= 0 || canvas.height <= 0) return;
				const sr = stageEl.getBoundingClientRect();
				if (sr.width <= 0 || sr.height <= 0) return;
				if (sr.width / sr.height > canvas.width / canvas.height) {
					canvas.style.height = "100%";
					canvas.style.width = "auto";
				} else {
					canvas.style.width = "100%";
					canvas.style.height = "auto";
				}
			}, []);

			useEffect(() => () => {
				if (typeof cleanupResizeRef.current === "function") cleanupResizeRef.current();
			}, []);

			const [isStacked, setIsStacked] = useState(() => (typeof matchMedia === "function" ? matchMedia("(max-width: 899px)").matches : false));
			const touchRef = useRef(null);
			const lastTouchAtRef = useRef(0);
			const imeProxyRef = useRef(null);
			const imeBarInputRef = useRef(null);
			const imeComposingRef = useRef(false);
			const [imeOpen, setImeOpen] = useState(false);
			const [imeDraft, setImeDraft] = useState("");
			const [imeSending, setImeSending] = useState(false);

			useEffect(() => {
				if (typeof matchMedia !== "function") return void 0;
				const mq = matchMedia("(max-width: 899px)");
				const sync = () => setIsStacked(mq.matches);
				sync();
				mq.addEventListener("change", sync);
				return () => mq.removeEventListener("change", sync);
			}, []);

			const sendInsertText = useCallback(async (text, submit = false) => {
				if (!text || !activeSession?.port) return false;
				setImeSending(true);
				setActionErr("");
				try {
					const res = await fetch(POD_BROWSER_EXEC_ROUTE, {
						method: "POST",
						credentials: "same-origin",
						headers: { "Content-Type": "application/json", Accept: "application/json" },
						body: JSON.stringify({
							action: "inserttext",
							session: activeSession.session || "",
							text,
							submit: Boolean(submit)
						})
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok || data?.ok === false) {
						setActionErr(data?.error || "发送文字失败");
						return false;
					}
					return true;
				} catch {
					setActionErr("发送文字失败");
					return false;
				} finally {
					setImeSending(false);
				}
			}, [activeSession?.port, activeSession?.session]);

			const sendPressKey = useCallback(async (key) => {
				if (!key || !activeSession?.port) return;
				try {
					await fetch(POD_BROWSER_EXEC_ROUTE, {
						method: "POST",
						credentials: "same-origin",
						headers: { "Content-Type": "application/json", Accept: "application/json" },
						body: JSON.stringify({ action: "press", session: activeSession.session || "", key })
					});
				} catch { /* ignore */ }
			}, [activeSession?.port, activeSession?.session]);

			const syncViewport = useCallback((force = false) => {
				if (!b.open || b.mode !== "pure" || !activeSession?.port || activeSession.engine === "lightpanda") return;
				if (!force && (draggingRef.current || document.documentElement.hasAttribute("data-cc-keyboard"))) return;
				const stageEl = stageRef.current;
				if (!stageEl) return;
				const rect = stageEl.getBoundingClientRect();
				const w = Math.max(320, Math.min(2560, Math.round(rect.width)));
				const h = Math.max(200, Math.min(2160, Math.round(rect.height)));
				const prev = lastSyncedVpRef.current;
				if (!force && prev.port === activeSession.port && Math.abs(prev.w - w) < 14 && Math.abs(prev.h - h) < 14) return;
				lastSyncedVpRef.current = { port: activeSession.port, w, h };
				fetch(POD_BROWSER_EXEC_ROUTE, {
					method: "POST",
					credentials: "same-origin",
					headers: { "Content-Type": "application/json", Accept: "application/json" },
					body: JSON.stringify({
						action: "viewport",
						session: activeSession.session || "",
						width: w,
						height: h
					})
				}).catch(() => {});
			}, [b.open, b.mode, activeSession?.port, activeSession?.session, activeSession?.engine]);

			// 随分屏大小（桌面左右/移动上下/全屏）实时等比贴合画布，并在停止缩放后自动重排 Chrome 视口
			useEffect(() => {
				if (!b.open || b.mode !== "pure" || !activeSession?.port || activeSession.engine === "lightpanda") return void 0;
				const stageEl = stageRef.current;
				if (!stageEl) return void 0;
				const schedule = (delay = 220, force = false) => {
					clearTimeout(vpTimerRef.current);
					vpTimerRef.current = setTimeout(() => syncViewport(force), delay);
				};
				fitCanvasToStage();
				schedule(180, false);
				let ro = null;
				if (typeof ResizeObserver === "function") {
					ro = new ResizeObserver(() => {
						fitCanvasToStage();
						if (!draggingRef.current) schedule(220, false);
					});
					ro.observe(stageEl);
				}
				return () => {
					clearTimeout(vpTimerRef.current);
					if (ro) ro.disconnect();
				};
			}, [b.open, b.mode, b.mobileFull, isStacked, activeSession?.port, activeSession?.engine, syncViewport, fitCanvasToStage]);

			const onStartResize = useCallback((event) => {
				if (event.pointerType === "mouse" && event.button !== 0) return;
				event.preventDefault();
				event.stopPropagation();
				if (typeof cleanupResizeRef.current === "function") cleanupResizeRef.current();

				const vertical = isStacked;
				const resizerEl = event.currentTarget;
				const pointerId = event.pointerId;
				try { resizerEl?.setPointerCapture?.(pointerId); } catch { /* ignore */ }

				draggingRef.current = true;
				document.documentElement.dataset.ccBrowserDragging = "1";
				let latestSize = vertical ? browserPanelStore.get().height : browserPanelStore.get().width;
				let pendingPos = null;
				let rafId = 0;
				let finished = false;

				const applyPreview = (pos) => (vertical
					? browserPanelStore.previewHeight(pos)
					: browserPanelStore.previewWidth(window.innerWidth - pos));

				const flush = () => {
					rafId = 0;
					if (finished || pendingPos === null) return;
					latestSize = applyPreview(pendingPos);
					fitCanvasToStage();
				};

				const finish = (persist = true) => {
					if (finished) return;
					finished = true;
					draggingRef.current = false;
					if (rafId) {
						cancelAnimationFrame(rafId);
						rafId = 0;
					}
					if (pendingPos !== null && persist) {
						latestSize = applyPreview(pendingPos);
					}
					delete document.documentElement.dataset.ccBrowserDragging;
					window.removeEventListener("pointermove", onMove, true);
					window.removeEventListener("pointerup", onUp, true);
					window.removeEventListener("pointercancel", onUp, true);
					window.removeEventListener("blur", onBlur);
					window.removeEventListener("keydown", onKey, true);
					resizerEl?.removeEventListener?.("lostpointercapture", onUp);
					try {
						if (resizerEl?.hasPointerCapture?.(pointerId)) resizerEl.releasePointerCapture(pointerId);
					} catch { /* ignore */ }
					cleanupResizeRef.current = null;
					if (persist) {
						if (vertical) browserPanelStore.setHeight(latestSize);
						else browserPanelStore.setWidth(latestSize);
					}
					fitCanvasToStage();
					clearTimeout(vpTimerRef.current);
					vpTimerRef.current = setTimeout(() => syncViewport(true), 60);
				};

				const onMove = (e) => {
					if (finished) return;
					// 五重防粘死核心：一旦鼠标左键已松开（即使 pointerup 被弹窗/切焦点吞掉），立即结束拖动
					if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
						finish(true);
						return;
					}
					pendingPos = vertical ? e.clientY : e.clientX;
					if (!rafId) rafId = requestAnimationFrame(flush);
				};
				const onUp = () => finish(true);
				const onBlur = () => finish(true);
				const onKey = (e) => {
					if (e.key === "Escape") finish(true);
				};

				cleanupResizeRef.current = () => finish(false);
				window.addEventListener("pointermove", onMove, true);
				window.addEventListener("pointerup", onUp, true);
				window.addEventListener("pointercancel", onUp, true);
				window.addEventListener("blur", onBlur);
				window.addEventListener("keydown", onKey, true);
				resizerEl?.addEventListener?.("lostpointercapture", onUp);
			}, [isStacked, syncViewport, fitCanvasToStage]);

			const isWidePane = typeof window !== "undefined" && b.width >= Math.round(window.innerWidth * 0.54);
			const toggleExpandPane = useCallback(() => {
				if (isStacked) {
					browserPanelStore.toggleMobileFull();
					clearTimeout(vpTimerRef.current);
					vpTimerRef.current = setTimeout(() => syncViewport(true), 220);
					return;
				}
				const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
				const target = isWidePane ? Math.round(vw * 0.44) : Math.round(vw * 0.64);
				browserPanelStore.setWidth(target);
				clearTimeout(vpTimerRef.current);
				vpTimerRef.current = setTimeout(() => syncViewport(true), 220);
			}, [isStacked, isWidePane, syncViewport]);

			const stopPaneEvent = useCallback((event) => {
				event.stopPropagation();
			}, []);

			if (!b.open) return null;

			const stage = b.mode === "full"
				? (effectiveUrl
					? h("iframe", { key: `${effectiveUrl}-${iframeKey}`, className: "cc-browser-iframe", src: effectiveUrl, title: "Pod 实时浏览器控制台", allow: "clipboard-read; clipboard-write" })
					: h("div", { className: "cc-browser-empty" },
						h("h4", null, "尚未配置浏览器访问地址"),
						h("p", null, "点右上角齿轮填写你的浏览器面板域名（如 https://surf.example.com），即可在分屏内无缝查看与接管。")))
				: (!effectiveUrl
					? h("div", { className: "cc-browser-empty" },
						h("h4", null, "尚未配置浏览器画面地址"),
						h("p", null, "填写浏览器面板地址后，即可在此实时预览画面并用鼠标键盘或触屏接管操作。"),
						h("form", {
							className: "cc-browser-quickform",
							onSubmit: (e) => {
								e.preventDefault();
								if (endpointDraft.trim()) browserPanelStore.setCustomUrl(endpointDraft);
							}
						},
							h("input", { type: "url", placeholder: "https://surf.example.com", value: endpointDraft, onChange: (e) => setEndpointDraft(e.target.value) }),
							h("button", { type: "submit" }, "保存")))
					: (!activeSession
						? h("div", { className: "cc-browser-empty" },
							h("h4", null, b.available ? "当前没有活跃浏览器会话" : "未检测到本机浏览器面板"),
							h("p", null, b.available ? "你可以直接输入网址立即打开，或在 Surf 中发起浏览任务，浏览器启动后画面会自动接入。" : "请确认本机 agent-browser-dashboard 服务已启动（默认 4848 端口）。"),
							b.available ? h("form", {
								className: "cc-browser-quickform",
								onSubmit: (e) => {
									e.preventDefault();
									const target = quickUrl.trim();
									if (target && target !== "https://") runAction("open", { url: target });
								}
							},
								h("input", { type: "text", placeholder: "输入网址直接打开，如 https://example.com", value: quickUrl, onChange: (e) => setQuickUrl(e.target.value) }),
								h("button", { type: "submit", disabled: busy }, busy ? "启动中…" : "打开")) : null)
						: h(Fragment, null,
							h("canvas", {
								ref: canvasRef,
								className: "cc-browser-canvas",
								tabIndex: 0,
								style: hasFrame ? void 0 : { opacity: 0.01 },
								onTouchStart: (e) => {
									if (e.touches.length !== 1) {
										touchRef.current = null;
										return;
									}
									const t = e.touches[0];
									lastTouchAtRef.current = performance.now();
									touchRef.current = {
										startX: t.clientX,
										startY: t.clientY,
										lastX: t.clientX,
										lastY: t.clientY,
										moved: false,
										lastWheelAt: 0,
										accX: 0,
										accY: 0
									};
								},
								onTouchMove: (e) => {
									const st = touchRef.current;
									if (!st || e.touches.length !== 1) return;
									const t = e.touches[0];
									const dx = st.lastX - t.clientX;
									const dy = st.lastY - t.clientY;
									st.lastX = t.clientX;
									st.lastY = t.clientY;
									if (!st.moved && Math.hypot(t.clientX - st.startX, t.clientY - st.startY) >= 8) {
										st.moved = true;
									}
									if (!st.moved) return;
									e.preventDefault();
									st.accX += dx;
									st.accY += dy;
									const now = performance.now();
									if (now - st.lastWheelAt < 24) return;
									const pt = coordsOf(t);
									if (!pt) return;
									const sendDx = Math.round(st.accX * 1.4);
									const sendDy = Math.round(st.accY * 1.4);
									st.accX = 0;
									st.accY = 0;
									st.lastWheelAt = now;
									if (sendDx === 0 && sendDy === 0) return;
									sendWs({
										type: "input_mouse",
										eventType: "mouseWheel",
										x: pt.x,
										y: pt.y,
										button: "none",
										clickCount: 0,
										deltaX: sendDx,
										deltaY: sendDy,
										modifiers: 0
									});
								},
								onTouchEnd: (e) => {
									const st = touchRef.current;
									touchRef.current = null;
									lastTouchAtRef.current = performance.now();
									if (!st) return;
									const t = e.changedTouches?.[0];
									if (!t) return;
									const pt = coordsOf(t);
									if (!pt) return;
									if (st.moved) {
										const remDx = Math.round(st.accX * 1.4);
										const remDy = Math.round(st.accY * 1.4);
										if (remDx !== 0 || remDy !== 0) {
											sendWs({
												type: "input_mouse",
												eventType: "mouseWheel",
												x: pt.x,
												y: pt.y,
												button: "none",
												clickCount: 0,
												deltaX: remDx,
												deltaY: remDy,
												modifiers: 0
											});
										}
										return;
									}
									e.preventDefault();
									canvasRef.current?.focus();
									sendWs({ type: "input_mouse", eventType: "mouseMoved", x: pt.x, y: pt.y, button: "none", buttons: 0, clickCount: 0, modifiers: 0 });
									sendWs({ type: "input_mouse", eventType: "mousePressed", x: pt.x, y: pt.y, button: "left", buttons: 1, clickCount: 1, modifiers: 0 });
									sendWs({ type: "input_mouse", eventType: "mouseReleased", x: pt.x, y: pt.y, button: "left", buttons: 0, clickCount: 1, modifiers: 0 });
								},
								onTouchCancel: () => {
									touchRef.current = null;
								},
								onMouseDown: (e) => {
									if (performance.now() - lastTouchAtRef.current < 450) return;
									e.preventDefault();
									(imeProxyRef.current ?? canvasRef.current)?.focus({ preventScroll: true });
									sendMouse("mousePressed", e);
								},
								onMouseUp: (e) => {
									if (performance.now() - lastTouchAtRef.current < 450) return;
									e.preventDefault();
									sendMouse("mouseReleased", e);
								},
								onMouseMove: (e) => {
									if (performance.now() - lastTouchAtRef.current < 450) return;
									const now = performance.now();
									if (now - lastMoveRef.current < 32 && e.buttons === 0) return;
									lastMoveRef.current = now;
									sendMouse("mouseMoved", e);
								},
								onContextMenu: (e) => e.preventDefault(),
								onWheel: (e) => {
									e.preventDefault();
									const pt = coordsOf(e);
									if (!pt) return;
									sendWs({
										type: "input_mouse",
										eventType: "mouseWheel",
										x: pt.x,
										y: pt.y,
										button: "none",
										clickCount: 0,
										deltaX: e.deltaX,
										deltaY: e.deltaY,
										modifiers: browserModifiers(e)
									});
								},
								onKeyDown: (e) => {
									if (e.isComposing) return;
									e.preventDefault();
									const special = BROWSER_KEY_MAP[e.key];
									const text = special?.text ?? (e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : void 0);
									sendWs({
										type: "input_keyboard",
										eventType: "keyDown",
										key: e.key,
										code: e.code,
										...(text !== void 0 ? { text } : {}),
										windowsVirtualKeyCode: browserKeyCode(e),
										modifiers: browserModifiers(e)
									});
								},
								onKeyUp: (e) => {
									if (e.isComposing) return;
									e.preventDefault();
									sendWs({
										type: "input_keyboard",
										eventType: "keyUp",
										key: e.key,
										code: e.code,
										windowsVirtualKeyCode: browserKeyCode(e),
										modifiers: browserModifiers(e)
									});
								},
								onPaste: (e) => {
									const text = e.clipboardData?.getData("text");
									if (!text) return;
									e.preventDefault();
									sendInsertText(text, false);
								}
							}),
							// 桌面端原生中文输入法透明代理框（支持系统拼音/五笔候选窗与中文粘贴）
							h("input", {
								ref: imeProxyRef,
								type: "text",
								className: "cc-browser-ime-proxy",
								tabIndex: -1,
								"aria-hidden": true,
								autoComplete: "off",
								autoCorrect: "off",
								autoCapitalize: "off",
								spellCheck: false,
								onCompositionStart: () => { imeComposingRef.current = true; },
								onCompositionEnd: (e) => {
									imeComposingRef.current = false;
									const text = e.data || e.currentTarget.value;
									e.currentTarget.value = "";
									if (text) sendInsertText(text, false);
								},
								onInput: (e) => {
									if (imeComposingRef.current || e.nativeEvent?.isComposing) return;
									const val = e.currentTarget.value;
									e.currentTarget.value = "";
									if (val && /[^\x00-\x7F]/.test(val)) sendInsertText(val, false);
								},
								onKeyDown: (e) => {
									if (imeComposingRef.current || e.isComposing || e.key === "Process" || e.keyCode === 229) return;
									if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && /[^\x00-\x7F]/.test(e.key)) {
										e.preventDefault();
										sendInsertText(e.key, false);
										return;
									}
									e.preventDefault();
									const special = BROWSER_KEY_MAP[e.key];
									const text = special?.text ?? (e.key.length === 1 && !e.ctrlKey && !e.metaKey ? e.key : void 0);
									sendWs({
										type: "input_keyboard",
										eventType: "keyDown",
										key: e.key,
										code: e.code,
										...(text !== void 0 ? { text } : {}),
										windowsVirtualKeyCode: browserKeyCode(e),
										modifiers: browserModifiers(e)
									});
								},
								onKeyUp: (e) => {
									if (imeComposingRef.current || e.isComposing || e.key === "Process" || e.keyCode === 229) return;
									e.preventDefault();
									sendWs({
										type: "input_keyboard",
										eventType: "keyUp",
										key: e.key,
										code: e.code,
										windowsVirtualKeyCode: browserKeyCode(e),
										modifiers: browserModifiers(e)
									});
								},
								onPaste: (e) => {
									const text = e.clipboardData?.getData("text");
									if (!text) return;
									e.preventDefault();
									e.currentTarget.value = "";
									sendInsertText(text, false);
								}
							}),
							!hasFrame ? h("div", { className: "cc-browser-empty", style: { position: "absolute", pointerEvents: "none" } },
								h("h4", null, wsLive ? "正在加载实时画面…" : "正在连接浏览器实时流…"),
								h("p", null, activeSession.engine === "lightpanda" ? "当前会话使用无头 Lightpanda 引擎（无图形界面），需视觉接管请切 Chrome 会话。" : "连接成功后可直接点击、滑动滚屏、打字或扫码登录。")) : null)));

			const expandLabel = isStacked
				? (b.mobileFull ? "退回上下分屏" : "浏览器全屏显示")
				: (isWidePane ? "恢复标准分屏宽度" : "扩宽浏览器分屏");
			const isExpanded = isStacked ? b.mobileFull : isWidePane;
			const footHint = actionErr
				? `提示：${actionErr}`
				: (b.mode === "pure" && activeSession
					? (isStacked
						? (b.mobileFull ? "单指滑动滚屏 · 点右侧「输文字」可打中文" : "拖底边调高度 · 单指滚网页 · 点「输文字」打中文")
						: "拖动左边缘可调宽度 · 支持中文输入法与粘贴")
					: (isStacked ? "上方浏览器 · 下方 Pod 对话" : "左侧对话 · 右侧同步看浏览器"));

			const pane = h("aside", {
				className: "cc-browser-pane",
				"aria-label": "Pod 实时浏览器分屏",
				onClick: stopPaneEvent,
				onMouseDown: stopPaneEvent,
				onMouseUp: stopPaneEvent,
				onPointerDown: stopPaneEvent,
				onPointerUp: stopPaneEvent,
				onKeyDown: stopPaneEvent,
				onKeyUp: stopPaneEvent
			},
				h("div", { className: "cc-browser-resizer", title: isStacked ? "上下拖动调整浏览器高度" : "拖动调整浏览器宽度", onPointerDown: onStartResize }),
				h("div", { className: "cc-browser-bar" },
					h("span", { className: "cc-browser-title" }, "Surf 浏览器"),
					h("span", { className: "cc-browser-live-pill", "data-live": (b.mode === "full" ? (effectiveUrl ? "1" : "0") : (wsLive ? "1" : "0")) },
						b.mode === "full" ? (effectiveUrl ? "完整面板" : "未配置") : (wsLive ? "● Live" : (activeSession ? "连接中" : "待机"))),
					h("div", { className: "cc-browser-seg", role: "tablist", "aria-label": "视图切换" },
						h("button", { type: "button", role: "tab", "aria-selected": b.mode === "pure", "data-on": b.mode === "pure" ? "1" : "0", onClick: () => browserPanelStore.setMode("pure") }, "纯净接管"),
						h("button", { type: "button", role: "tab", "aria-selected": b.mode === "full", "data-on": b.mode === "full" ? "1" : "0", onClick: () => browserPanelStore.setMode("full") }, "完整面板")),
					h("button", {
						type: "button", className: "cc-browser-iconbtn",
						title: expandLabel,
						"aria-label": expandLabel,
						onClick: toggleExpandPane
					}, h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
						isExpanded
							? (isStacked
								? h("path", { d: "M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" })
								: h("path", { d: "M4 12h16M15 7l5 5-5 5M9 7l-5 5 5 5" }))
							: h("path", { d: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" }))),
					h("button", {
						type: "button", className: "cc-browser-iconbtn", title: "配置浏览器面板地址", "aria-label": "配置浏览器面板地址",
						onClick: () => {
							setEndpointDraft(effectiveUrl);
							setEditingEndpoint((v) => !v);
						}
					}, h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.9, strokeLinecap: "round", strokeLinejoin: "round" },
						h("circle", { cx: 12, cy: 12, r: 3 }),
						h("path", { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.08a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.08a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.08a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" }))),
					effectiveUrl ? h("a", {
						className: "cc-browser-iconbtn", href: effectiveUrl, target: "_blank", rel: "noopener noreferrer",
						title: "新标签页打开", "aria-label": "新标签页打开"
					}, h("svg", { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" },
						h("path", { d: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }))) : null,
					h("button", {
						type: "button", className: "cc-browser-iconbtn", title: "收起浏览器分屏", "aria-label": "收起浏览器分屏",
						onClick: () => browserPanelStore.setOpen(false)
					}, h("svg", { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" },
						h("path", { d: "M18 6 6 18M6 6l12 12" })))),
				editingEndpoint ? h("form", {
					className: "cc-browser-subbar",
					onSubmit: (e) => {
						e.preventDefault();
						browserPanelStore.setCustomUrl(endpointDraft);
						setEditingEndpoint(false);
					}
				},
					h("input", { className: "cc-browser-url", type: "url", placeholder: "输入浏览器面板域名（如 https://surf.example.com），留空恢复默认", value: endpointDraft, onChange: (e) => setEndpointDraft(e.target.value) }),
					h("button", { type: "submit", className: "cc-browser-foot-btn" }, "保存"),
					h("button", { type: "button", className: "cc-browser-foot-btn", onClick: () => setEditingEndpoint(false) }, "取消")) : null,
				b.mode === "pure" && activeSession ? h("form", {
					className: "cc-browser-subbar",
					onSubmit: (e) => {
						e.preventDefault();
						if (urlInput.trim()) runAction("open", { url: urlInput.trim() });
					}
				},
					b.sessions.length > 1 ? h("select", {
						className: "cc-browser-select",
						value: String(activeSession.port),
						onChange: (e) => browserPanelStore.setActivePort(Number(e.target.value))
					}, b.sessions.map((s) => h("option", { key: s.port, value: String(s.port) }, `${s.session || s.port} (${s.engine})`))) : null,
					h("button", { type: "button", className: "cc-browser-iconbtn", disabled: busy, title: "后退", "aria-label": "后退", onClick: () => runAction("back") }, "←"),
					h("button", { type: "button", className: "cc-browser-iconbtn", disabled: busy, title: "前进", "aria-label": "前进", onClick: () => runAction("forward") }, "→"),
					h("button", { type: "button", className: "cc-browser-iconbtn", disabled: busy, title: "刷新", "aria-label": "刷新", onClick: () => runAction("reload") }, "↻"),
					h("input", {
						className: "cc-browser-url", type: "text", value: urlInput, placeholder: "输入网址按回车跳转…",
						onChange: (e) => setUrlInput(e.target.value)
					})) : (b.mode === "full" && effectiveUrl ? h("div", { className: "cc-browser-subbar" },
					h("span", { style: { fontSize: "12px", opacity: 0.72, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 } }, effectiveUrl),
					h("button", { type: "button", className: "cc-browser-foot-btn", onClick: () => setIframeKey((k) => k + 1) }, "刷新面板")) : null),
				h("div", { ref: stageRef, className: "cc-browser-stage" }, stage),
				b.mode === "pure" && activeSession && imeOpen ? h("form", {
					className: "cc-browser-subbar",
					style: { borderTop: "1px solid rgba(20, 163, 168, .18)", borderBottom: 0 },
					onSubmit: async (e) => {
						e.preventDefault();
						if (!imeDraft) return;
						const ok = await sendInsertText(imeDraft, true);
						if (ok) setImeDraft("");
					}
				},
					h("input", {
						ref: imeBarInputRef,
						className: "cc-browser-url",
						style: { fontFamily: "inherit", fontSize: "13px" },
						type: "text",
						value: imeDraft,
						placeholder: "点网页输入框后在此输入中文，回车发送并提交…",
						onChange: (e) => setImeDraft(e.target.value)
					}),
					h("button", {
						type: "button", className: "cc-browser-foot-btn", disabled: imeSending || !imeDraft,
						onClick: async () => {
							const ok = await sendInsertText(imeDraft, false);
							if (ok) setImeDraft("");
						}
					}, "填入"),
					h("button", { type: "submit", className: "cc-browser-foot-btn", disabled: imeSending || !imeDraft }, "发送↵"),
					h("button", { type: "button", className: "cc-browser-foot-btn", title: "发送退格键", onClick: () => sendPressKey("Backspace") }, "⌫")) : null,
				h("div", { className: "cc-browser-foot" },
					h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, footHint),
					h("span", { style: { display: "inline-flex", alignItems: "center", gap: "6px", flex: "none" } },
						b.mode === "pure" && activeSession ? h("button", {
							type: "button", className: "cc-browser-foot-btn",
							onClick: () => {
								setImeOpen((v) => {
									const next = !v;
									if (next) setTimeout(() => imeBarInputRef.current?.focus(), 30);
									return next;
								});
							}
						}, imeOpen ? "收起输入" : "输文字") : null,
						activeSession ? h("button", {
							type: "button", className: "cc-browser-foot-btn", disabled: busy,
							onClick: () => runAction("close")
						}, "关闭浏览器") : null)));

			return pane;
		}

		function HeaderMore({ sessionId, useSessions, setModule, unsetModule, renewModule, theme, subscribeTheme }) {
			usePodConfig();
			const isMobile = useIsMobile();
			const sidebarCollapsed = useSidebarCollapsed();
			const scheme = useSyncExternalStore(subscribeTheme, () => theme.getTheme().active.colorScheme);
			const themeBtnRef = useRef(null);
			const [anchor, setAnchor] = useState(null);
			const [items, setItems] = useState([]);
			const byId = typeof useSessions === "function" ? useSessions((s) => s.byId) : void 0;
			const close = useCallback(() => setAnchor(null), []);
			if (isMobile || sidebarCollapsed) {
				const dark = scheme === "dark";
				const label = dark ? "切换到浅色" : "切换到深色";
				const onToggleTheme = (event) => {
					event.stopPropagation();
					const nextScheme = dark ? "light" : "dark";
					themePour.pour({
						originEl: themeBtnRef.current,
						direction: nextScheme,
						applyTheme: () => theme.setTheme(nextScheme)
					});
				};
				return h("div", { className: "cc-header-actions-wrap" },
					h(BrowserToggleButton),
					h("button", { ref: themeBtnRef, type: "button", className: "cc-header-more", "aria-label": label, title: label, onClick: onToggleTheme }, dark ? MOON_ICON : SUN_ICON));
			}
			const toggle = (event) => {
				event.stopPropagation();
				if (anchor !== null) {
					setAnchor(null);
					return;
				}
				const base = headerItems(event.currentTarget);
				const mods = typeof setModule === "function" ? moduleItems(sessionId, byId?.[sessionId], byId, setModule, unsetModule, renewModule) : [];
				setItems(mods.length === 0 ? base : base.length > 0 ? [...base, "sep", ...mods] : mods);
				setAnchor(event.currentTarget);
			};
			return h("div", { className: "cc-header-actions-wrap" },
				h(BrowserToggleButton),
				h("button", { type: "button", className: "cc-header-more", "aria-label": "更多", "aria-haspopup": "menu", "aria-expanded": anchor !== null, title: "更多", onClick: toggle },
					h("svg", { width: 16, height: 16, viewBox: "0 0 16 16", fill: "currentColor", "aria-hidden": true },
						h("circle", { cx: 3.5, cy: 8, r: 1.4 }), h("circle", { cx: 8, cy: 8, r: 1.4 }), h("circle", { cx: 12.5, cy: 8, r: 1.4 }))),
				h(PopMenu, { anchor, onClose: close, items, align: "right" }));
		}

		// 每次页面加载在宽屏上展开一次侧栏（侧栏是「Pod + 模块」的入口）；之后手动收起不再干预。窄屏是抽屉式侧栏，不动。
		const EXPAND_MIN_WIDTH = "(min-width: 768px)";
		let sidebarExpandedOnce = false;

		function BrandMark({ useSessions, openRouter, openSession, startSession, bindSession, openPanel, openSettings, expandSidebar }) {
			usePodConfig();
			const [state, pulse] = useRouterStatus(useSessions, true);
			const byId = typeof useSessions === "function" ? useSessions((s) => s.byId) : void 0;
			usePendingBind(byId, bindSession);
			useEffect(() => {
				if (sidebarExpandedOnce) return;
				sidebarExpandedOnce = true;
				if (matchMedia(EXPAND_MIN_WIDTH).matches) expandSidebar();
			}, [expandSidebar]);
			const routerId = typeof useSessions === "function" ? useSessions((s) => pickRouterId(s.byId)) : null;
			knownRouterId = routerId ?? knownRouterId;
			useEffect(() => {
				// 等认领时由 beginPending 写「向 <模块> 提问」，这里不覆盖
				if (pendingBind !== null) return;
				document.documentElement.style.setProperty("--cc-ask", JSON.stringify(askLabel(byId, routerId)));
			}, [byId, routerId]);
			const percent = useContextPercent();
			const level = percent === null || percent < CONTEXT_WARN ? null : percent >= CONTEXT_CRITICAL ? "critical" : "warn";
			const title = level === null ? "Pod · 点击打开菜单" : `Pod · 上下文已用 ${percent}%，建议换新会话（点击打开菜单）`;
			// Pod 嵌在原生「打开侧边栏」按钮里：移入/聚焦事件冒泡上去会让 dsh 弹出「打开侧边栏」提示（手机上点一下也会，一两秒后冒出来），在这里拦下
			const markRef = useRef(null);
			useEffect(() => {
				const el = markRef.current;
				if (el === null) return;
				const stop = (event) => event.stopPropagation();
				const types = ["pointerover", "pointerout", "mouseover", "mouseout", "focusin", "focusout"];
				for (const type of types) el.addEventListener(type, stop);
				return () => {
					for (const type of types) el.removeEventListener(type, stop);
				};
			}, []);
			return h(Fragment, null,
				h("span", {
					ref: markRef,
					className: "cc-pod-wrap cc-brand-mark cc-brand-hit", role: "button", tabIndex: 0, "aria-haspopup": "menu", "aria-label": title, title,
					onClick: onBrandClick,
					onKeyDown: (event) => {
						if (event.key === "Enter" || event.key === " ") onBrandClick(event);
					}
				},
					h(PodGlyph, { state, pulse, size: BRAND_GLYPH, brand: true }),
					level === null ? null : h("span", { className: "cc-pod-badge", "data-level": level, "aria-label": `上下文已用 ${percent}%` })),
				h(BrandMenu, {
					routerId,
					modules: moduleEntries(byId, routerId),
					openRouter: (id) => {
						endPending();
						openRouter(id);
					},
					openModule: (entry) => openModuleEntry(entry, byId, openSession, startSession),
					startFresh: () => {
						beginPending({ kind: "main", name: MAIN_TITLE, previousMain: routerId, dir: MAIN_DIR }, byId);
						startPendingSession(startSession, MAIN_DIR);
					},
					openPanel,
					openSettings,
					expandSidebar
				}));
		}

		function BrandName() {
			return h("span", { className: "cc-brand-name cc-brand-hit", onClick: onBrandClick }, h("span", { className: "cc-brand-pre" }, "DSH"), "Pods");
		}

		function HeroMark({ useSessions, useSessionStatus, startMain, openSession }) {
			usePendingTick();
			const booting = useBooting();
			const { settled: setupSettled } = useSetupStatusState();
			const anchorRef = useRef(null);
			const [allowFallback, setAllowFallback] = useState(false);
			const byId = typeof useSessions === "function" ? useSessions((s) => s.byId) : null;
			const routerId = byId == null ? null : pickRouterId(byId);
			// 新开的模块会话或首次打开尚未建主会话时，引导卡挂到首页输入框上方（等开屏结束、检查就绪且输入框坐标稳定后再入场）
			const guideName = pendingBind?.kind === "module" && guideVisible(pendingBind.name)
				? pendingBind.name
				: guideVisible(MAIN_TITLE) && (pendingBind?.kind === "main" || routerId === null)
					? MAIN_TITLE
					: null;
			const rect = useCardRect(anchorRef, guideName !== null);
			useEffect(() => {
				heroGuideMountCount += 1;
				notifyPending();
				return () => {
					heroGuideMountCount = Math.max(0, heroGuideMountCount - 1);
					notifyPending();
				};
			}, []);
			useEffect(() => {
				if (booting || !setupSettled || guideName === null || rect !== null) {
					setAllowFallback(false);
					return void 0;
				}
				const timer = setTimeout(() => {
					if (document.querySelector("[data-composer-card]") === null) setAllowFallback(true);
				}, 400);
				return () => clearTimeout(timer);
			}, [booting, setupSettled, guideName, rect]);
			const effectiveRect = rect ?? (allowFallback ? (() => {
				const sidebarW = window.innerWidth >= 768 ? 280 : 0;
				const paneW = Math.max(260, window.innerWidth - sidebarW);
				const width = Math.min(520, paneW - 24);
				const left = Math.round(sidebarW + (paneW - width) / 2);
				const top = Math.round(window.innerHeight * 0.72);
				return { card: null, left, top, bottom: top, width, gutter: 0 };
			})() : null);
			const rectReady = useStableRect(effectiveRect, !booting && setupSettled && guideName !== null);
			// 开屏或首次 setup-status 返回前保持静默占位，不先画星铃再闪切引导卡
			if (booting || !setupSettled) {
				return h("span", { ref: anchorRef, className: "cc-dock-anchor", "aria-hidden": true });
			}
			if (guideName === null) return h(ConversationPet, { useSessions, useSessionStatus, openSession });
			const onFill = guideName === MAIN_TITLE && (pendingBind?.kind !== "main" || rect === null) && typeof startMain === "function"
				? async (prompt) => {
					await startMain(byId, prompt);
					const snippet = prompt.slice(0, 12);
					const deadline = Date.now() + 3000;
					while (Date.now() < deadline) {
						const input = document.querySelector("[data-composer-input]");
						const value = input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement ? input.value : input?.textContent ?? "";
						if (input != null && value.includes(snippet)) {
							input.focus();
							return true;
						}
						await new Promise((resolve) => setTimeout(resolve, 60));
					}
					const card = document.querySelector("[data-composer-card]");
					return fillComposer(card ?? rect?.card ?? null, prompt);
				}
				: null;
			return h(Fragment, null,
				h("span", { ref: anchorRef, className: "cc-dock-anchor", "aria-hidden": true }),
				rectReady && effectiveRect !== null ? ReactDOM.createPortal(h(GuideCard, { key: guideName, name: guideName, rect: effectiveRect, onFill }), document.body) : null);
		}

		// ---- 侧栏「Pod + 模块」与会话头部 ----
		function hashOf(text) {
			let hash = 0;
			for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
			return hash;
		}

		const UNREAD_MELT_MS = 480;
		/** 新消息水泡：头像（鲸）吐出一个空心水泡飘在右上角外；不再是新消息（你点进去看了）时水泡破掉。 */
		function UnreadBubble({ show, color }) {
			const [phase, setPhase] = useState(show ? "in" : "gone");
			useEffect(() => {
				if (show) {
					setPhase("in");
					return void 0;
				}
				if (phase !== "in") return void 0;
				setPhase("out");
				const timer = setTimeout(() => setPhase("gone"), UNREAD_MELT_MS);
				return () => clearTimeout(timer);
			}, [show]);
			if (phase === "gone") return null;
			return h("span", { className: "cc-unread", "data-phase": phase, style: { "--cc-bub": color } });
		}

		/** 头像：Pod 主会话用活的 Pod 字形；模块用 Pod 同族字形，内置模块各有固定的颜色和小圆排布。 */
		function SessionAvatar({ id, isRouter, running, routerState, routerPulse, unread }) {
			// 有你还没看过的新消息（模块做完了活、定时推送）：头像吐出一个同色泡泡
			const look = isRouter ? null : MODULE_LOOKS[id] ?? MODULE_LOOK_LIST[hashOf(id) % MODULE_LOOK_LIST.length];
			const badge = unread === undefined ? null : h(UnreadBubble, { show: unread, color: look?.color ?? "#4d6bfe" });
			if (isRouter) {
				return h("span", { className: "cc-av cc-av-pod", "data-running": running || undefined, "aria-hidden": true },
					h(PodGlyph, { state: routerState ?? "idle", pulse: routerPulse ?? 0, size: undefined }), badge);
			}
			// 模块在跑时：小圆绕大圆来回摆（和 Pod 字形「思考」同一个动作），外圈再加一道呼吸环
			const origin = `${look.core[0]}px ${look.core[1]}px`;
			return h("span", { className: "cc-av", style: { "--cc-ring": look.color }, "data-running": running || undefined, "aria-hidden": true },
				h("svg", { viewBox: "0 0 64 64" },
					h("circle", { className: "cc-av-core", cx: look.core[0], cy: look.core[1], r: 18, style: { transformOrigin: origin } }),
					h("g", { className: "cc-av-sats", style: { transformOrigin: origin } },
						look.sats.map(([x, y, r], index) => h("circle", { key: index, cx: x, cy: y, r })))), badge);
		}

		// ---- 新消息提醒 ----
		// 每个会话记一个「看过时的动静指纹」，存在本机浏览器里；会话在你打开着的时候一直跟着更新。
		// 指纹不能只用 updatedAt：它只在有人给会话发消息时才变，模块把活干完、回了话并不会动它。
		// 所以再加上轮次大纲（turnOutline）的条数和最后一轮有没有回复：一轮做完，回复出现，指纹就变。
		// 之后指纹变了、会话又不在运行中，就算有新消息。手机和电脑各记各的。
		const SEEN_KEY = "cc-pod-seen-v2";
		function activityKey(summary) {
			const outline = summary?.projectionValues?.turnOutline;
			const last = Array.isArray(outline) && outline.length > 0 ? outline[outline.length - 1] : null;
			return `${toTime(summary?.updatedAt)}|${Array.isArray(outline) ? outline.length : 0}|${last?.response ? 1 : 0}`;
		}
		function loadSeen() {
			try {
				const value = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
				return value !== null && typeof value === "object" ? value : null;
			} catch {
				return null;
			}
		}
		function useSeen(byId, currentId) {
			const [seen, setSeen] = useState(loadSeen);
			useEffect(() => {
				if (byId == null || Object.keys(byId).length === 0) return;
				setSeen((prev) => {
					let next = prev;
					// 第一次用：现有的全部当作已读，不一上来就满屏泡泡；之后新冒出来的会话也先记下当前指纹
					const base = next ?? {};
					for (const summary of Object.values(byId)) {
						if (!summary?.id || summary.blank === true || base[summary.id] !== undefined) continue;
						next = next === prev || next === null ? { ...base } : next;
						next[summary.id] = activityKey(summary);
					}
					if (next === null) next = {};
					const key = currentId != null && byId[currentId] != null ? activityKey(byId[currentId]) : null;
					if (key !== null && next[currentId] !== key) next = { ...next, [currentId]: key };
					if (next !== prev) {
						try {
							localStorage.setItem(SEEN_KEY, JSON.stringify(next));
						} catch {}
					}
					return next;
				});
			}, [byId, currentId]);
			return seen;
		}
		function isUnread(summary, seen, currentId) {
			if (summary == null || seen === null || summary.id === currentId || summary.running === true) return false;
			return seen[summary.id] !== undefined && seen[summary.id] !== activityKey(summary);
		}

		function shortTime(ms) {
			if (!Number.isFinite(ms)) return "";
			const date = new Date(ms);
			const now = new Date();
			const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
			if (ms >= startOfToday) return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
			if (ms >= startOfToday - 86400000) return "昨天";
			return `${date.getMonth() + 1}月${date.getDate()}日`;
		}

		/** 主视图正在显示的会话（与 dsh 原生列表同一判断：被主视图引用的那一个）。 */
		function mainViewSessionId(byId) {
			for (const summary of Object.values(byId ?? {})) if ((summary?.retainedBy?.mainView ?? 0) > 0) return summary.id;
			return null;
		}

		/** 输入框提示语：主会话「向 Pod 提问」，模块「向 <模块名> 提问」，其他会话（临时对话、分支、Worker 记录）只写「发消息」。 */
		function askLabel(byId, routerId) {
			const current = mainViewSessionId(byId);
			if (current === null || current === routerId) return `向 ${MAIN_TITLE} 提问`;
			const name = pinnedSessions.has(current) ? moduleNameOf(byId[current]) : "";
			return name !== "" ? `向 ${name} 提问` : "发消息";
		}

		// ---- 侧栏搜索：会话（按标题；服务端开了全文索引时也搜内容）+ 记忆（主会话工作区下 memory/ 里的文件） ----
		const MEMORY_DIR = "memory";
		const SEARCH_LIMIT = 20;
		const SEARCH_DEBOUNCE_MS = 250;
		const MEMORY_CACHE_MS = 60000;
		let fullTextOff = false; // 服务端把全文索引关了（openAt: never）时，本页不再请求
		let memoryCache = null; // { at, sessionId, docs: [{ name, title, text }] }

		/** dsh 的 remote 调用不抛错，返回 { ok, value } / { ok: false, error }：取出 value，失败时抛出。 */
		function unwrap(result, what) {
			if (result?.ok !== true) throw new Error(`${what}: ${result?.error?.code ?? ""} ${result?.error?.message ?? "失败"}`);
			return result.value;
		}

		/** 读记忆文件（INDEX.md 只是目录，不算一条记忆）；一分钟内重复搜索用缓存。 */
		async function loadMemory(files, sessionId, signal) {
			if (memoryCache !== null && memoryCache.sessionId === sessionId && Date.now() - memoryCache.at < MEMORY_CACHE_MS) return memoryCache.docs;
			const listing = unwrap(await files.list(sessionId, MEMORY_DIR, signal), "列记忆目录");
			const names = listing.entries.filter((e) => e.type === "file" && e.name.endsWith(".md") && e.name !== "INDEX.md").map((e) => e.name);
			const docs = await Promise.all(names.map(async (name) => {
				try {
					const page = unwrap(await files.read(sessionId, `${MEMORY_DIR}/${name}`, {}, signal), `读 ${name}`);
					const heading = page.text.match(/^#\s+(.+)$/m)?.[1]?.trim();
					return { name, title: heading || name.replace(/\.md$/, ""), text: page.text };
				} catch (error) {
					console.error(`pod-ui: 读记忆 ${name} 失败`, error);
					return null;
				}
			}));
			memoryCache = { at: Date.now(), sessionId, docs: docs.filter((doc) => doc !== null) };
			return memoryCache.docs;
		}

		/** 正文（标题行除外，标题已经是结果的名字）里第一处含关键词的那一行，去掉 markdown 记号，作为结果的说明。 */
		function lineWith(text, needle) {
			const line = text.split("\n").find((l) => !/^\s*#/.test(l) && l.toLowerCase().includes(needle)) ?? "";
			return line.replace(/^[\s#>*-]+/, "").trim();
		}

		/** 内容搜索和记忆要请求服务端，打字停下 250ms 后再查；会话标题直接在本地过滤。 */
		function useRemoteResults(query, routerId, search) {
			const [state, setState] = useState({ query: "", content: [], memories: [] });
			useEffect(() => {
				if (query === "") return void 0;
				const needle = query.toLowerCase();
				const controller = new AbortController();
				const timer = setTimeout(async () => {
					const memoryHits = routerId === null ? Promise.resolve([]) : search.memory(routerId, controller.signal)
						.then((docs) => docs.filter((doc) => doc.name.toLowerCase().includes(needle) || doc.text.toLowerCase().includes(needle))
							.map((doc) => ({ name: doc.name, title: doc.title, sub: lineWith(doc.text, needle) || doc.name })))
						.catch((error) => {
							if (!controller.signal.aborted) console.error("pod-ui: 搜索记忆失败", error);
							return [];
						});
					const [content, memories] = await Promise.all([search.content(query, controller.signal), memoryHits]);
					if (!controller.signal.aborted) setState({ query, content, memories });
				}, SEARCH_DEBOUNCE_MS);
				return () => {
					clearTimeout(timer);
					controller.abort();
				};
			}, [query, routerId, search]);
			return state.query === query ? state : null;
		}

		const MEMORY_ICON = h("svg", { viewBox: "0 0 20 20", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" },
			h("path", { d: "M5.5 2.5h6l3.5 3.5v11.5h-9.5z" }), h("path", { d: "M11.5 2.5V6H15M8 10h5M8 13h4" }));

		function SearchResults({ query, byId, routerId, currentId, search, openSession }) {
			const remote = useRemoteResults(query, routerId, search);
			const needle = query.toLowerCase();
			const usable = (s) => s != null && s.origin !== "subagent" && s.blank !== true && !archivedSessions.has(s.id);
			const nameOf = (s) => s.id === routerId ? MAIN_TITLE : titleOf(s) || "未命名会话";
			const titleHits = Object.values(byId ?? {}).filter((s) => usable(s) && nameOf(s).toLowerCase().includes(needle))
				.sort((a, b) => (toTime(b.updatedAt) || 0) - (toTime(a.updatedAt) || 0))
				.map((s) => ({ summary: s, sub: s.id === routerId ? "主会话" : pinnedSessions.has(s.id) ? "模块" : shortTime(toTime(s.updatedAt)) }));
			const seen = new Set(titleHits.map((hit) => hit.summary.id));
			const contentHits = (remote?.content ?? []).filter((item) => !seen.has(item.sessionId) && usable(byId?.[item.sessionId]))
				.map((item) => ({ summary: byId[item.sessionId], sub: item.snippet }));
			const sessions = [...titleHits, ...contentHits].slice(0, SEARCH_LIMIT);
			const memories = remote?.memories ?? [];
			const sessionRow = ({ summary, sub }) => h("button", {
				key: summary.id, type: "button", className: "cc-mod", "aria-current": summary.id === currentId ? "true" : undefined, onClick: () => openSession(summary.id)
			},
			h(SessionAvatar, { id: pinnedSessions.has(summary.id) ? moduleNameOf(summary) : summary.id, isRouter: summary.id === routerId, running: false }),
			h("span", { className: "cc-mod-name" }, nameOf(summary)),
			h("span", { className: "cc-mod-time" }, shortTime(toTime(summary.updatedAt))),
			h("span", { className: "cc-mod-sub" }, sub));
			const memoryRow = (memory) => h("button", { key: memory.name, type: "button", className: "cc-mod", title: `${MEMORY_DIR}/${memory.name}`, onClick: () => search.openMemory(routerId, memory.name) },
				h("span", { className: "cc-av cc-av-mem", "aria-hidden": true }, MEMORY_ICON),
				h("span", { className: "cc-mod-name" }, memory.title),
				h("span", { className: "cc-mod-time" }),
				h("span", { className: "cc-mod-sub" }, memory.sub));
			const empty = remote !== null && sessions.length === 0 && memories.length === 0;
			return h(Fragment, null,
				sessions.length > 0 ? h("div", { className: "cc-mods-group" }, "会话") : null,
				sessions.map(sessionRow),
				memories.length > 0 ? h("div", { className: "cc-mods-group" }, "记忆") : null,
				memories.map(memoryRow),
				remote === null ? h("div", { className: "cc-mods-empty" }, "正在搜索记忆…") : null,
				empty ? h("div", { className: "cc-mods-empty" }, `没有找到「${query}」`) : null);
		}

		function SearchBox({ value, onChange }) {
			return h("label", { className: "cc-search" },
				h("svg", { width: 15, height: 15, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, "aria-hidden": true },
					h("circle", { cx: 7, cy: 7, r: 4.6 }), h("path", { d: "M10.5 10.5 14 14", strokeLinecap: "round" })),
				h("input", {
					type: "search", value, placeholder: "搜索会话与记忆", "aria-label": "搜索会话与记忆", autoComplete: "off",
					onChange: (event) => onChange(event.target.value),
					onKeyDown: (event) => {
						if (event.key === "Escape") onChange("");
					}
				}));
		}

		function ModuleList({ useSessions, workspacesList, openSession, startSession, search, wide }) {
			usePodConfig();
			// getSnapshot / subscribe 是方法（内部用 this），必须带着 workspacesList 调用
			const subscribe = useCallback((listener) => workspacesList.subscribe(listener), [workspacesList]);
			const snapshot = useSyncExternalStore(subscribe, () => workspacesList.getSnapshot());
			const byId = useSessions((s) => s.byId);
			const live = useSyncExternalStore(podLiveStore.subscribe, podLiveStore.get);
			const [routerState, routerPulse] = useRouterStatus(useSessions, true);
			const [query, setQuery] = useState("");
			const seen = useSeen(byId, mainViewSessionId(byId));
			const geminiTasks = useGeminiTasks(null);
			const museTasks = useMuseTasks(null);
			// 轮询 status.txt 的对象：所有已建会话的模块（不含主会话：它的一句话由界面自己数）
			const statusTargets = moduleEntries(byId, pickRouterId(byId)).filter((e) => e.summary != null).map((e) => ({ id: e.summary.id, updatedAt: e.summary.updatedAt, running: e.summary.running === true }));
			useModuleStatus(statusTargets);
			const routerSummary = byId?.[pickRouterId(byId)];
			const timeOf = useTurnTimes([routerSummary, ...moduleEntries(byId, pickRouterId(byId)).map((e) => e.summary)]);
			if (wide === false) return null;
			void snapshot; // 订阅只为在置顶/归档变化时重画；数据走同步好的 pinnedSessions / archivedSessions
			const routerId = pickRouterId(byId);
			const currentId = mainViewSessionId(byId);
			const searchBox = h(SearchBox, { value: query, onChange: setQuery });
			if (query.trim() !== "") {
				return h("nav", { className: "cc-mods", "aria-label": "搜索结果" }, searchBox,
					h(SearchResults, {
						query: query.trim(), byId, routerId, currentId, search,
						openSession: (id) => {
							endPending();
							setQuery("");
							openSession(id);
						}
					}));
			}
			// 自己在跑，或有 Worker 在替它跑，都算运行中
			const busyParents = new Set();
			const workerCounts = new Map();
			for (const s of Object.values(byId ?? {})) {
				if (s?.running !== true || s.parentId == null) continue;
				busyParents.add(s.parentId);
				workerCounts.set(s.parentId, (workerCounts.get(s.parentId) ?? 0) + 1);
			}
			// 派出去的 Gemini / Muse 还在跑也算
			const museCountFor = (summary) => summary == null ? 0 : museBusyCount(museVisible(summary.id, byId), museTasks);
			const running = (summary) => summary != null && (summary.running === true || busyParents.has(summary.id) || geminiBusyCount(geminiOwnerOf(summary.id, byId), geminiTasks) > 0 || museCountFor(summary) > 0);
			const globalPaused = live.control?.globalPaused === true;
			const row = ({ key, seed, isRouter, name, desc, summary, sub, paused, onClick }) => h("button", {
				key, type: "button", className: "cc-mod", "aria-current": summary != null && summary.id === currentId ? "true" : undefined, onClick,
				"aria-label": isUnread(summary, seen, currentId) ? `${name}（有新消息）` : undefined
			},
			h(SessionAvatar, { id: seed, isRouter, running: running(summary), routerState, routerPulse, unread: isUnread(summary, seen, currentId) && !running(summary) }),
			h("span", { className: "cc-mod-name" }, name, desc ? h("em", null, desc) : null, paused ? h("span", { className: "cc-mod-paused" }, "已暂停") : null),
			h("span", { className: "cc-mod-time" }, summary == null ? "" : shortTime(timeOf(summary))),
			h("span", { className: "cc-mod-sub", "data-running": running(summary) || undefined },
				paused ? "已暂停 · 可在控制台恢复" : oneLineStatus(summary, running(summary), summary == null ? "" : helperText(workerCounts.get(summary.id) ?? 0, geminiBusyCount(geminiOwnerOf(summary.id, byId), geminiTasks), museCountFor(summary)), sub)));
			const router = routerId === null ? null : byId[routerId];
			const modules = moduleEntries(byId, routerId);
			return h("nav", { className: "cc-mods", "aria-label": "主会话与模块" },
				searchBox,
				// 主会话行一开始就画出来（会话列表约 1 秒后才到，等它会让这一行晚一拍蹦出来）；数据到了再补时间，之前点击不做事
				row({ key: "pod-main", seed: "pod-main", isRouter: true, name: "Pod", desc: "主会话", summary: router ?? null, paused: globalPaused, sub: "主会话 · 什么都可以交给我", onClick: () => {
					if (!router) return;
					endPending();
					openSession(router.id);
				} }),
				h("div", { className: "cc-mods-group" }, "模块"),
				modules.map((entry) => row({
					key: entry.summary?.id ?? entry.name, seed: entry.name, isRouter: false, name: entry.name, desc: entry.desc, summary: entry.summary,
					paused: isModulePaused(live.control, entry.name, moduleSlugOf(entry.dir, MAIN_DIR)),
					sub: "待命中", onClick: () => openModuleEntry(entry, byId, openSession, startSession)
				})));
		}

		// 左下角的你：只有一个用户（私人部署），名字和缩写写死
				const SUN_ICON = h("svg", { width: 17, height: 17, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", "aria-hidden": true },
			h("circle", { cx: 10, cy: 10, r: 2.6 }), h("path", { d: "M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4" }));
		const MOON_ICON = h("svg", { width: 17, height: 17, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinejoin: "round", "aria-hidden": true },
			h("path", { d: "M16 12.2A6.5 6.5 0 0 1 7.8 4a6.5 6.5 0 1 0 8.2 8.2z" }));

		/** 打开 dsh 设置后点进指定的设置页（导航行只有文字，中英文都认）。 */
		function openSettingsSection(openSettings, labels) {
			openSettings();
			let tries = 0;
			const pick = () => {
				const row = [...document.querySelectorAll('[role="dialog"] nav button')].find((el) => labels.includes((el.textContent ?? "").trim()));
				if (row !== undefined) row.click();
				else if (++tries < 40) setTimeout(pick, 50);
			};
			setTimeout(pick, 0);
		}

		/** 探测 dsh-auth-gate：没装、超时或出错都按「没装」处理。 */
		async function probeGate(signal) {
			try {
				const res = await fetch(GATE_STATUS_PATH, { credentials: "same-origin", headers: { Accept: "application/json" }, signal });
				return parseGateStatus(res.headers.get("content-type"), await res.text());
			} catch {
				return parseGateStatus(null, "");
			}
		}

		/** 走插件原生的登出：POST 表单，和它在设置页里的「退出登录」按钮一样。 */
		function submitGateLogout() {
			const form = document.createElement("form");
			form.method = "post";
			form.action = GATE_LOGOUT_URL;
			form.style.display = "none";
			document.body.append(form);
			form.submit();
		}

		const GATE_PROBE_MS = 4000;

		/** 侧栏底部：头像 + 用户名（点开账号菜单）+ 浅色/深色注水切换（跟着当前实际配色切到另一种；dsh 的「跟随系统」在设置里还能选回来）。 */
		function MdInline({ nodes }) {
			return nodes.map((node, index) => {
				if (node.t === "text") return node.v;
				if (node.t === "code") return h("code", { key: index }, node.v);
				if (node.t === "strong") return h("strong", { key: index }, h(MdInline, { nodes: node.c }));
				if (node.t === "em") return h("em", { key: index }, h(MdInline, { nodes: node.c }));
				return h("a", { key: index, href: node.href, target: "_blank", rel: "noopener noreferrer nofollow" }, h(MdInline, { nodes: node.c }));
			});
		}

		/** Markdown 渲染：parseMarkdown 只给数据结构，这里全部用 React 元素当文本输出，不用 innerHTML，原文里的 HTML/脚本不会执行。 */
		function MdBlocks({ blocks }) {
			return blocks.map((block, index) => {
				const inline = (nodes) => h(MdInline, { nodes });
				switch (block.type) {
					case "heading": return h(`h${block.level}`, { key: index }, inline(block.c));
					case "rule": return h("hr", { key: index });
					case "code": return h("pre", { key: index }, h("code", null, block.text));
					case "quote": return h("blockquote", { key: index }, h(MdBlocks, { blocks: block.c }));
					case "table": return h("div", { key: index, className: "cc-md-table" }, h("table", null,
						h("thead", null, h("tr", null, block.head.map((cell, c) => h("th", { key: c }, inline(cell))))),
						h("tbody", null, block.rows.map((row, r) => h("tr", { key: r }, row.map((cell, c) => h("td", { key: c }, inline(cell))))))));
					case "list": return h(block.ordered ? "ol" : "ul", { key: index },
						block.items.map((item, i) => h("li", { key: i, style: item.depth > 0 ? { marginLeft: `${item.depth * 1.2}em` } : undefined, className: item.checked === undefined ? undefined : "cc-md-task" },
							item.checked === undefined ? null : h("span", { className: "cc-md-check", "aria-label": item.checked ? "已完成" : "未完成" }, item.checked ? "✓" : ""),
							inline(item.c))));
					default: return h("p", { key: index }, inline(block.c));
				}
			});
		}

		async function apiJson(url, options = {}) {
			const init = {
				credentials: "same-origin",
				headers: { Accept: "application/json", ...(options.body ? { "content-type": "application/json;charset=utf-8" } : {}), ...(options.headers ?? {}) },
				...options
			};
			const res = await fetch(url, init);
			let data = null;
			try {
				data = await res.json();
			} catch {
				data = { ok: false, error: `HTTP ${res.status}` };
			}
			return { status: res.status, ok: res.ok && data?.ok !== false, data };
		}

		function BudgetGauge({ budget, onArchive, archiving }) {
			if (!budget) return null;
			const info = formatBudgetSummary(budget);
			return h("div", { className: "cc-wb-bar" },
				h("div", { className: "cc-budget", "data-tone": info.tone },
					h("div", { className: "cc-budget-head" },
						h("span", null, "INDEX.md 加载预算"),
						h("b", null, `${info.text}（${info.percent}%）`)),
					h("div", { className: "cc-budget-track", role: "progressbar", "aria-valuenow": info.percent, "aria-valuemin": 0, "aria-valuemax": 100 },
						h("div", { className: "cc-budget-fill", style: { width: `${info.percent}%` } })),
					h("span", { className: "cc-budget-note" }, info.note)),
				typeof onArchive === "function" && (info.tone !== "ok" || (budget.lines ?? 0) > 160)
					? h("button", { type: "button", className: "cc-wb-btn", disabled: archiving, onClick: onArchive }, archiving ? "归档中…" : "一键归档旧条目")
					: null);
		}

		/**
		 * 账本只读阅读器 + 长期记忆工作台：
		 * - `.agent-log/*` 保持纯只读 Markdown 预览；
		 * - `memory/*.md` 自动解锁「预览 / 编辑（写前脱敏 + 并发冲突保护）/ 演化（Git 历史 + 彩色 Diff + 一键回滚）」及 `INDEX.md` 预算进度条。
		 */
		function ReadOnlyReader({ doc, onClose, onOpen, onDocUpdated }) {
			const nav = doc === null ? null : readerNav(doc.kind, doc.files, doc.path);
			const memoryName = memoryFileNameFromPath(doc?.path);
			const isMemory = memoryName !== null;
			const [mode, setMode] = useState("preview"); // preview | edit | history
			const [meta, setMeta] = useState(null); // { hash, budget, secrets }
			const [draft, setDraft] = useState("");
			const [commitNote, setCommitNote] = useState("");
			const [saving, setSaving] = useState(false);
			const [archiving, setArchiving] = useState(false);
			const [notice, setNotice] = useState(null); // { tone, text, conflict?: { currentText, currentHash } }
			const [historyState, setHistoryState] = useState({ status: "idle", gitAvailable: true, commits: [] });
			const [selectedCommit, setSelectedCommit] = useState(null);
			const [diffState, setDiffState] = useState({ status: "idle", text: "" });
			const [confirmRollback, setConfirmRollback] = useState(false);
			const [rollingBack, setRollingBack] = useState(false);
			const blocks = useMemo(() => doc?.text ? parseMarkdown(doc.text) : [], [doc?.text]);
			const diffLines = useMemo(() => parseUnifiedDiff(diffState.text), [diffState.text]);
			const bodyRef = useRef(null);

			useEffect(() => {
				setMode("preview");
				setMeta(null);
				setNotice(null);
				setCommitNote("");
				setHistoryState({ status: "idle", gitAvailable: true, commits: [] });
				setSelectedCommit(null);
				setDiffState({ status: "idle", text: "" });
				setConfirmRollback(false);
				if (bodyRef.current !== null) bodyRef.current.scrollTop = 0;
			}, [doc?.path]);

			useEffect(() => {
				if (typeof doc?.text === "string" && mode !== "edit") setDraft(doc.text);
			}, [doc?.text, mode]);

			// 长期记忆文件：从宿主接口拉取权威内容、hash、预算条与疑似密钥警告
			const refreshMemoryMeta = useCallback(async (name) => {
				if (!name) return;
				const res = await apiJson(`${POD_MEMORY_FILE_ROUTE}?name=${encodeURIComponent(name)}`);
				if (!res.ok) return;
				setMeta({ hash: res.data.hash, budget: res.data.budget ?? null, secrets: res.data.secrets ?? [] });
				if (typeof res.data.text === "string") {
					setDraft(res.data.text);
					onDocUpdated?.(`memory/${name}`, res.data.text);
				}
			}, [onDocUpdated]);

			useEffect(() => {
				if (!isMemory) return void 0;
				refreshMemoryMeta(memoryName);
				return void 0;
			}, [isMemory, memoryName, refreshMemoryMeta]);

			// 切到「演化」页签时加载 Git 提交历史
			const loadHistory = useCallback(async (name) => {
				if (!name) return;
				setHistoryState({ status: "loading", gitAvailable: true, commits: [] });
				const res = await apiJson(`${POD_MEMORY_HISTORY_ROUTE}?name=${encodeURIComponent(name)}&limit=30`);
				if (!res.ok) {
					setHistoryState({ status: "error", gitAvailable: false, commits: [] });
					return;
				}
				const commits = res.data.commits ?? [];
				setHistoryState({ status: "ok", gitAvailable: res.data.gitAvailable !== false, commits });
				setSelectedCommit((prev) => (prev && commits.some((c) => c.hash === prev) ? prev : commits[0]?.hash ?? null));
			}, []);

			useEffect(() => {
				if (isMemory && mode === "history") loadHistory(memoryName);
			}, [isMemory, mode, memoryName, loadHistory]);

			useEffect(() => {
				if (!isMemory || mode !== "history" || !selectedCommit) return void 0;
				let active = true;
				setConfirmRollback(false);
				setDiffState({ status: "loading", text: "" });
				apiJson(`${POD_MEMORY_DIFF_ROUTE}?commit=${encodeURIComponent(selectedCommit)}&name=${encodeURIComponent(memoryName)}`).then((res) => {
					if (!active) return;
					if (res.ok) setDiffState({ status: "ok", text: res.data.diff ?? "" });
					else setDiffState({ status: "error", text: "" });
				});
				return () => { active = false; };
			}, [isMemory, mode, selectedCommit, memoryName]);

			// 从搜索结果打开时，用 CSS Custom Highlight 标出关键词（不改渲染出来的 DOM），并滚到第一处
			const termsKey = (doc?.terms ?? []).join("\n");
			useEffect(() => {
				const registry = globalThis.CSS?.highlights;
				const root = bodyRef.current;
				const terms = termsKey === "" ? [] : termsKey.split("\n");
				if (mode !== "preview" || registry === undefined || typeof Highlight !== "function" || root === null || terms.length === 0 || typeof doc?.text !== "string") return void 0;
				const ranges = [];
				const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
				for (let node = walker.nextNode(); node !== null && ranges.length < 500; node = walker.nextNode()) {
					const lower = node.data.toLowerCase();
					if (lower.length !== node.data.length) continue;
					for (const term of terms) {
						for (let at = lower.indexOf(term); at >= 0; at = lower.indexOf(term, at + term.length)) {
							const range = new Range();
							range.setStart(node, at);
							range.setEnd(node, at + term.length);
							ranges.push(range);
						}
					}
				}
				if (ranges.length === 0) return void 0;
				ranges.sort((a, b) => a.compareBoundaryPoints(Range.START_TO_START, b));
				registry.set("cc-find", new Highlight(...ranges));
				const top = ranges[0].getBoundingClientRect().top - root.getBoundingClientRect().top;
				if (top > root.clientHeight * 0.6) root.scrollTop += top - root.clientHeight / 3;
				return () => registry.delete("cc-find");
			}, [doc?.path, doc?.text, termsKey, mode]);

			useEffect(() => {
				if (doc === null) return void 0;
				const onKey = (event) => {
					const tag = event.target?.tagName;
					const typing = tag === "TEXTAREA" || tag === "INPUT" || event.target?.isContentEditable;
					if (event.key === "Escape") onClose();
					else if (!typing && event.key === "ArrowLeft" && nav?.prev) onOpen(nav.prev);
					else if (!typing && event.key === "ArrowRight" && nav?.next) onOpen(nav.next);
				};
				document.addEventListener("keydown", onKey, true);
				return () => document.removeEventListener("keydown", onKey, true);
			}, [doc, onClose, onOpen, nav?.prev, nav?.next]);

			if (doc === null) return null;

			const handleSave = async () => {
				if (!memoryName || saving) return;
				setSaving(true);
				setNotice(null);
				const res = await apiJson(POD_MEMORY_SAVE_ROUTE, {
					method: "POST",
					body: JSON.stringify({
						name: memoryName,
						text: draft,
						expectedHash: meta?.hash ?? null,
						message: commitNote.trim(),
						redact: true
					})
				});
				setSaving(false);
				if (res.status === 409 && res.data?.conflict) {
					setNotice({
						tone: "warn",
						text: res.data.error || "文件在你编辑期间被更新过，请先载入最新版本再保存。",
						conflict: { currentText: res.data.currentText, currentHash: res.data.currentHash }
					});
					return;
				}
				if (!res.ok) {
					setNotice({ tone: "error", text: res.data?.error || "保存失败，请稍后重试。" });
					return;
				}
				const savedText = res.data.text ?? draft;
				setDraft(savedText);
				setCommitNote("");
				setMeta((cur) => ({ ...(cur ?? {}), hash: res.data.hash, budget: res.data.budget ?? cur?.budget ?? null, secrets: [] }));
				onDocUpdated?.(`memory/${memoryName}`, savedText);
				corpusCache = null;
				memoryCache = null;
				const redMsg = res.data.redactedCount > 0 ? `（已自动脱敏 ${res.data.redactedCount} 处疑似密钥）` : "";
				setNotice({ tone: "ok", text: `已保存并写入 Git 演化记录${redMsg}` });
			};

			const handleArchive = async () => {
				if (archiving) return;
				setArchiving(true);
				setNotice(null);
				const res = await apiJson(POD_MEMORY_ARCHIVE_ROUTE, { method: "POST", body: JSON.stringify({ targetLines: 160 }) });
				setArchiving(false);
				if (!res.ok) {
					setNotice({ tone: "error", text: res.data?.error || "归档失败" });
					return;
				}
				if (res.data.movedCount === 0) {
					setNotice({ tone: "info", text: "INDEX.md 当前已在合理预算内，无需归档。" });
					return;
				}
				setDraft(res.data.text);
				setMeta((cur) => ({ ...(cur ?? {}), hash: res.data.hash, budget: res.data.budget }));
				onDocUpdated?.("memory/INDEX.md", res.data.text);
				corpusCache = null;
				setNotice({ tone: "ok", text: `已将 ${res.data.movedCount} 条旧条目安全归档至 memory/archive.md 并记录提交。` });
			};

			const handleRollback = async () => {
				if (!memoryName || !selectedCommit || rollingBack) return;
				if (!confirmRollback) {
					setConfirmRollback(true);
					return;
				}
				setRollingBack(true);
				const res = await apiJson(POD_MEMORY_ROLLBACK_ROUTE, {
					method: "POST",
					body: JSON.stringify({ name: memoryName, commit: selectedCommit })
				});
				setRollingBack(false);
				setConfirmRollback(false);
				if (!res.ok) {
					setNotice({ tone: "error", text: res.data?.error || "回滚失败" });
					return;
				}
				setDraft(res.data.text);
				setMeta((cur) => ({ ...(cur ?? {}), hash: res.data.hash, budget: res.data.budget ?? cur?.budget ?? null }));
				onDocUpdated?.(`memory/${memoryName}`, res.data.text);
				corpusCache = null;
				memoryCache = null;
				setNotice({ tone: "ok", text: `已回滚至 ${res.data.restoredFrom}（保留了新的还原提交，可随时再切回）。` });
				loadHistory(memoryName);
			};

			const step = (target, label, icon) => h("button", {
				type: "button",
				className: "cc-reader-step",
				disabled: target === null,
				"aria-label": target === null ? label : `${label}：${target.label}`,
				title: target === null ? label : `${label}：${target.label}`,
				onClick: () => target && onOpen(target)
			}, icon);

			let content = null;
			if (mode === "edit" && isMemory) {
				content = h("div", { className: "cc-wb-editor" },
					h("textarea", {
						className: "cc-wb-textarea",
						value: draft,
						spellCheck: false,
						"aria-label": `编辑 ${memoryName}`,
						onChange: (event) => setDraft(event.target.value)
					}),
					h("div", { className: "cc-wb-editor-foot" },
						h("input", {
							type: "text",
							className: "cc-wb-input",
							value: commitNote,
							placeholder: "可选：修改说明（写入 Git 演化历史）",
							onChange: (event) => setCommitNote(event.target.value)
						}),
						h("button", { type: "button", className: "cc-wb-btn", onClick: () => { setDraft(doc.text ?? ""); setMode("preview"); } }, "取消"),
						h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: saving, onClick: handleSave }, saving ? "保存中…" : "保存（自动脱敏）")));
			} else if (mode === "history" && isMemory) {
				if (historyState.status === "loading") {
					content = h("p", { className: "cc-reader-note" }, "正在读取 Git 记忆演化记录…");
				} else if (!historyState.gitAvailable) {
					content = h("p", { className: "cc-reader-note" }, "当前宿主机未检测到 git，无法显示记忆演化历史。");
				} else if (historyState.commits.length === 0) {
					content = h("p", { className: "cc-reader-note" }, "该文件还没有 Git 提交记录，保存一次修改后即可查看演化历史。");
				} else {
					const activeCommit = historyState.commits.find((c) => c.hash === selectedCommit) ?? historyState.commits[0];
					content = h("div", { className: "cc-wb-history" },
						h("div", { className: "cc-wb-commits" },
							historyState.commits.map((c) => h("button", {
								key: c.hash,
								type: "button",
								className: "cc-wb-commit",
								"aria-current": c.hash === selectedCommit ? "true" : undefined,
								onClick: () => setSelectedCommit(c.hash)
							},
								h("b", null, c.message || "(无说明)"),
								h("small", null, `${c.shortHash} · ${(c.date ?? "").slice(0, 16).replace("T", " ")}`)))),
						h("div", { className: "cc-wb-diff-pane" },
							activeCommit ? h("div", { className: "cc-wb-diff-head" },
								h("span", null, `${activeCommit.shortHash} · ${activeCommit.message}`),
								h("button", {
									type: "button",
									className: confirmRollback ? "cc-wb-btn cc-wb-btn-danger" : "cc-wb-btn",
									disabled: rollingBack,
									onClick: handleRollback
								}, rollingBack ? "回滚中…" : confirmRollback ? "再次点击确认回滚" : "回滚到此版本")) : null,
							diffState.status === "loading"
								? h("p", { className: "cc-reader-note" }, "正在加载 Diff…")
								: diffLines.length === 0
									? h("p", { className: "cc-reader-note" }, "该提交无文本差异。")
									: h("pre", { className: "cc-wb-diff" },
										diffLines.map((line, i) => h("span", { key: i, className: "cc-diff-line", "data-kind": line.kind }, `${line.text}\n`)))));
				}
			} else {
				content = doc.error
					? h("p", { className: "cc-reader-note" }, "读取失败，稍后再试")
					: doc.text === null
						? h("p", { className: "cc-reader-note" }, "正在读取…")
						: h("div", { className: "cc-md" }, h(MdBlocks, { blocks }));
			}

			return ReactDOM.createPortal(h("div", { className: `cc-reader-mask${isMemory ? " cc-mask-top" : ""}`, onPointerDown: (event) => {
				if (event.target === event.currentTarget) onClose();
			} },
				h("section", { className: `cc-reader${isMemory ? " cc-reader-wide" : ""}`, role: "dialog", "aria-modal": true, "aria-label": doc.title },
					h("header", null,
						h("b", null, doc.title),
						h("small", null, isMemory ? `${doc.path} · 记忆工作台（0600 原子写盘 + 脱敏）` : `${doc.path} · 只读`),
						isMemory
							? h("div", { className: "cc-wb-tabs", role: "tablist", "aria-label": "记忆模式", style: { gridRow: "1 / 3", gridColumn: 2 } },
								[["preview", "预览"], ["edit", "编辑"], ["history", "演化"]].map(([id, label]) => h("button", {
									key: id,
									type: "button",
									role: "tab",
									"aria-selected": mode === id,
									onClick: () => { setMode(id); setNotice(null); }
								}, label)))
							: nav.total > 1 ? h("div", { className: "cc-reader-nav", role: "group", "aria-label": "切换" },
								step(nav.prev, nav.prevLabel, "‹"),
								h("span", null, `${nav.position} / ${nav.total}`),
								step(nav.next, nav.nextLabel, "›")) : null,
						h("button", { type: "button", className: "cc-icon-btn cc-reader-close", "aria-label": "关闭", title: "关闭", onClick: onClose }, "×")),
					isMemory && memoryName === "INDEX.md" && meta?.budget ? h(BudgetGauge, { budget: meta.budget, onArchive: handleArchive, archiving }) : null,
					isMemory && (meta?.secrets?.length ?? 0) > 0
						? h("div", { className: "cc-wb-banner", "data-tone": "critical" },
							h("span", null, `安全提示：本文件检测到 ${meta.secrets.length} 处疑似明文密钥，切换到「编辑」直接点保存即可自动脱敏。`),
							h("button", { type: "button", className: "cc-wb-btn", onClick: () => setMode("edit") }, "去脱敏保存"))
						: null,
					notice
						? h("div", { className: "cc-wb-banner", "data-tone": notice.tone },
							h("span", null, notice.text),
							notice.conflict
								? h("button", {
									type: "button",
									className: "cc-wb-btn",
									onClick: () => {
										setDraft(notice.conflict.currentText);
										setMeta((cur) => ({ ...(cur ?? {}), hash: notice.conflict.currentHash }));
										onDocUpdated?.(`memory/${memoryName}`, notice.conflict.currentText);
										setNotice({ tone: "info", text: "已载入最新版本，请重新核对后再保存。" });
									}
								}, "载入最新版本")
								: null)
						: null,
					h("div", { ref: bodyRef, className: "cc-reader-body" }, content))), document.body);
		}

		async function listFolder(files, sessionId, folder) {
			try {
				return unwrap(await files.list(sessionId, folder), `列 ${folder}`).entries ?? [];
			} catch (error) {
				// 目录还不存在（比如今天还没写过账本）就当空的
				if (/ENOENT|not\s*found|不存在/i.test(String(error?.message ?? error))) return [];
				throw error;
			}
		}

		// ---- 头像菜单的「搜索账本和记忆」：把最近 SEARCH_LEDGER_DAYS 天账本和全部记忆读到浏览器里，在本地按关键词过滤 ----
		const CORPUS_CACHE_MS = 60000;
		const CORPUS_READS = 6;
		let corpusCache = null; // { at, sessionId, docs: [{ kind, path, label, hint, text }] }

		async function readAll(files, sessionId, list, kind, signal) {
			const docs = new Array(list.length).fill(null);
			let next = 0;
			const worker = async () => {
				while (next < list.length && !signal.aborted) {
					const index = next++;
					const file = list[index];
					try {
						docs[index] = { kind, path: file.path, label: file.label, hint: file.hint, text: unwrap(await files.read(sessionId, file.path, {}, signal), `读 ${file.path}`).text ?? "" };
					} catch (error) {
						if (!signal.aborted) console.error(`pod-ui: 读 ${file.path} 失败`, error);
					}
				}
			};
			await Promise.all(Array.from({ length: Math.min(CORPUS_READS, list.length) }, worker));
			return docs.filter((doc) => doc !== null);
		}

		/** 账本新的在前，记忆按修改时间新的在前；记忆索引只是目录，不参与搜索。一分钟内重复打开用缓存。 */
		async function loadCorpus(files, sessionId, signal) {
			if (corpusCache !== null && corpusCache.sessionId === sessionId && Date.now() - corpusCache.at < CORPUS_CACHE_MS) return corpusCache.docs;
			const now = new Date();
			const [ledgerEntries, memoryEntries] = await Promise.all([listFolder(files, sessionId, LEDGER_FOLDER), listFolder(files, sessionId, MEMORY_FOLDER)]);
			const days = ledgerWithinDays(pickLedgerDays(ledgerEntries, now, SEARCH_LEDGER_DAYS), now, SEARCH_LEDGER_DAYS);
			const memories = pickRecentMemories(memoryEntries, now, Infinity).filter((file) => file.path !== `${MEMORY_FOLDER}/INDEX.md`);
			const [ledgerDocs, memoryDocs] = await Promise.all([readAll(files, sessionId, days, "ledger", signal), readAll(files, sessionId, memories, "memory", signal)]);
			if (signal.aborted) throw new DOMException("aborted", "AbortError");
			corpusCache = { at: Date.now(), sessionId, docs: [...ledgerDocs, ...memoryDocs] };
			return corpusCache.docs;
		}

		const FIND_ICON = h("svg", { width: 15, height: 15, viewBox: "0 0 20 20", fill: "none", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round", "aria-hidden": true },
			h("circle", { cx: 8.5, cy: 8.5, r: 5.5 }), h("path", { d: "M12.6 12.6 17 17" }));

		function Marked({ text, terms }) {
			return highlightParts(text, terms).map((part, index) => part.hit ? h("mark", { key: index }, part.text) : part.text);
		}

		/** 搜索面板：和阅读页同一张磨砂卡片；输入即过滤，点结果在阅读页打开，‹ › 在结果之间切换。Esc 或点外面关闭。 */
		function DocFinder({ finder, corpus, onChange, onPick, onClose }) {
			const inputRef = useRef(null);
			const scope = normalizeScope(finder?.scope);
			const query = finder?.query ?? "";
			const terms = useMemo(() => searchTerms(query), [query]);
			const hits = useMemo(() => {
				if (corpus.status !== "ok") return [];
				return searchDocs(scope === "all" ? corpus.docs : corpus.docs.filter((doc) => doc.kind === scope), query);
			}, [corpus, scope, query]);
			const open = finder !== null && finder.open;
			useEffect(() => {
				if (open) inputRef.current?.focus();
			}, [open]);
			useEffect(() => {
				if (!open) return void 0;
				const onKey = (event) => {
					if (event.key === "Escape" && !event.isComposing) onClose();
				};
				document.addEventListener("keydown", onKey, true);
				return () => document.removeEventListener("keydown", onKey, true);
			}, [open, onClose]);
			if (!open) return null;
			const summary = searchSummary({ status: corpus.status, scope, query, hits });
			const hitRow = (hit) => h("li", { key: hit.path },
				h("button", { type: "button", className: "cc-find-hit", onClick: () => onPick(hit, hits, terms) },
					h("span", { className: "cc-find-tag", "data-kind": hit.kind }, hit.kind === "ledger" ? "账本" : "记忆"),
					h("b", null, h(Marked, { text: hit.label, terms })),
					h("small", null, [hit.hint, `${hit.count} 处`].filter(Boolean).join(" · ")),
					hit.snippets.map((line, index) => h("p", { key: index }, h(Marked, { text: line, terms })))));
			return ReactDOM.createPortal(h("div", { className: "cc-reader-mask", onPointerDown: (event) => {
				if (event.target === event.currentTarget) onClose();
			} },
				h("section", { className: "cc-reader cc-find", role: "dialog", "aria-modal": true, "aria-label": "搜索账本和记忆" },
					h("header", null,
						h("label", { className: "cc-search cc-find-input" }, FIND_ICON,
							h("input", {
								ref: inputRef,
								type: "search",
								value: query,
								placeholder: "搜索账本和记忆",
								"aria-label": "关键词",
								onChange: (event) => onChange({ query: event.target.value }),
								onKeyDown: (event) => {
									if (event.key === "Enter" && !event.nativeEvent.isComposing && hits.length > 0) onPick(hits[0], hits, terms);
								}
							})),
						h("div", { className: "cc-find-scopes", role: "radiogroup", "aria-label": "范围" },
							SEARCH_SCOPES.map((item) => h("button", {
								key: item.id,
								type: "button",
								role: "radio",
								"aria-checked": item.id === scope,
								onClick: () => {
									onChange({ scope: item.id });
									inputRef.current?.focus();
								}
							}, item.label))),
						h("button", { type: "button", className: "cc-icon-btn cc-reader-close", "aria-label": "关闭", title: "关闭", onClick: onClose }, "×")),
					h("div", { className: "cc-reader-body" },
						h("p", { className: "cc-find-sum", "aria-live": "polite" }, summary),
						hits.length > 0 ? h("ul", { className: "cc-find-list" }, hits.map(hitRow)) : null))), document.body);
		}

		/** Pod 控制台：集中提供「记忆治理 / 健康巡检 Sentinel / 调度与急停 / 密文保险箱 / 无状态预设包 / 外部 IM 桥接」。 */
		function PodConsole({ open, initialTab = "memory", onClose, onOpenMemory, onOpenSession, byId, sessionStatusMap, routerId, onInterruptWorkers }) {
			const [tab, setTab] = useState(initialTab);
			const [memOverview, setMemOverview] = useState(null);
			const [memLoading, setMemLoading] = useState(false);
			const [archiving, setArchiving] = useState(false);
			const [sentinel, setSentinel] = useState(null);
			const [sentinelLoading, setSentinelLoading] = useState(false);
			const [controlState, setControlState] = useState(null);
			const [guardForm, setGuardForm] = useState({ maxStallContinuations: 2, maxIdenticalErrors: 3, parentDecidesNonRedline: true, untrustedInputDemotion: true, coalesceWakes: true });
			const [vault, setVault] = useState({ secrets: [], requests: [] });
			const [secretForm, setSecretForm] = useState({ id: "", label: "", envVar: "", allowedHosts: "", value: "" });
			const [reqValues, setReqValues] = useState({});
			const [confirmRevokeId, setConfirmRevokeId] = useState(null);
			const [presets, setPresets] = useState([]);
			const [presetText, setPresetText] = useState("");
			const [presetPreview, setPresetPreview] = useState(null);
			const [presetOverwrite, setPresetOverwrite] = useState(false);
			const [bridge, setBridge] = useState(null);
			const [bridgeForm, setBridgeForm] = useState({ provider: "feishu", enabled: false, webhookUrl: "", secret: "", events: ["sentinel_alert", "manual"] });
			const [busy, setBusy] = useState(false);
			const [msg, setMsg] = useState(null); // { tone, text }

			useEffect(() => {
				if (open) {
					setTab(initialTab);
					setMsg(null);
					setConfirmRevokeId(null);
				}
			}, [open, initialTab]);

			useEffect(() => {
				if (!open) return void 0;
				const onKey = (event) => {
					if (event.key === "Escape" && !event.isComposing) onClose();
				};
				document.addEventListener("keydown", onKey, true);
				return () => document.removeEventListener("keydown", onKey, true);
			}, [open, onClose]);

			const loadMemoryOverview = useCallback(async () => {
				setMemLoading(true);
				const res = await apiJson(POD_MEMORY_OVERVIEW_ROUTE);
				setMemLoading(false);
				if (res.ok) setMemOverview(res.data);
				else setMsg({ tone: "error", text: res.data?.error || "读取记忆概览失败" });
			}, []);

			const loadSentinel = useCallback(async () => {
				setSentinelLoading(true);
				const res = await apiJson(POD_SENTINEL_ROUTE);
				setSentinelLoading(false);
				if (res.ok) setSentinel(res.data);
				else setMsg({ tone: "error", text: res.data?.error || "运行 Sentinel 巡检失败" });
			}, []);

			const loadControl = useCallback(async () => {
				const res = await apiJson(POD_CONTROL_STATE_ROUTE);
				if (res.ok && res.data?.state) {
					setControlState(res.data.state);
					podLiveStore.setControl(res.data.state);
					if (res.data.state.guardrails) setGuardForm({ ...res.data.state.guardrails });
				}
			}, []);

			const loadVault = useCallback(async () => {
				const res = await apiJson(POD_SECRETS_LIST_ROUTE);
				if (res.ok) {
					const next = { secrets: res.data.secrets ?? [], requests: res.data.requests ?? [] };
					setVault(next);
					podLiveStore.setSecretRequests(next.requests);
				}
			}, []);

			const loadPresets = useCallback(async () => {
				const res = await apiJson(POD_PRESETS_LIST_ROUTE);
				if (res.ok) setPresets(res.data.presets ?? []);
			}, []);

			const loadBridge = useCallback(async () => {
				const res = await apiJson(POD_BRIDGE_STATUS_ROUTE);
				if (res.ok && res.data?.bridge) {
					const b = res.data.bridge;
					setBridge(b);
					setBridgeForm({
						provider: b.provider || "feishu",
						enabled: Boolean(b.enabled),
						webhookUrl: "",
						secret: "",
						events: Array.isArray(b.events) && b.events.length > 0 ? b.events : ["sentinel_alert", "manual"]
					});
				}
			}, []);

			useEffect(() => {
				if (!open) return;
				setMsg(null);
				if (tab === "memory") loadMemoryOverview();
				else if (tab === "sentinel") loadSentinel();
				else if (tab === "control") { loadControl(); loadVault(); }
				else if (tab === "secrets") loadVault();
				else if (tab === "presets") loadPresets();
				else if (tab === "bridge") loadBridge();
			}, [open, tab, loadMemoryOverview, loadSentinel, loadControl, loadVault, loadPresets, loadBridge]);

			if (!open) return null;

			const handleArchive = async () => {
				setArchiving(true);
				const res = await apiJson(POD_MEMORY_ARCHIVE_ROUTE, { method: "POST", body: JSON.stringify({ targetLines: 160 }) });
				setArchiving(false);
				if (!res.ok) {
					setMsg({ tone: "error", text: res.data?.error || "归档失败" });
					return;
				}
				setMsg({
					tone: "ok",
					text: res.data.movedCount > 0 ? `已归档 ${res.data.movedCount} 条旧条目至 memory/archive.md` : "INDEX.md 当前已在预算内，无需归档"
				});
				loadMemoryOverview();
			};

			const handlePushSentinelToIm = async () => {
				setBusy(true);
				const res = await apiJson(POD_BRIDGE_NOTIFY_ROUTE, { method: "POST", body: JSON.stringify({ kind: "sentinel" }) });
				setBusy(false);
				setMsg(res.ok
					? { tone: "ok", text: `已通过 ${res.data.provider} 发送 Sentinel 巡检简报` }
					: { tone: "error", text: res.data?.error || "发送失败，请先在「外部 IM 桥接」中配置并启用 Webhook" });
			};

			const handleExportPreset = async () => {
				setBusy(true);
				const res = await apiJson(POD_PRESETS_EXPORT_ROUTE, { method: "POST", body: JSON.stringify({ includeGlobalAgents: true }) });
				setBusy(false);
				if (!res.ok) {
					setMsg({ tone: "error", text: res.data?.error || "导出失败" });
					return;
				}
				try {
					const blob = new Blob([res.data.markdown], { type: "text/markdown;charset=utf-8" });
					const url = URL.createObjectURL(blob);
					const a = document.createElement("a");
					a.href = url;
					a.download = res.data.filename || "dsh-pod-preset.md";
					document.body.appendChild(a);
					a.click();
					a.remove();
					setTimeout(() => URL.revokeObjectURL(url), 1000);
				} catch {
					setPresetText(res.data.markdown);
				}
				const red = res.data.redactedCount > 0 ? `，自动脱敏 ${res.data.redactedCount} 处凭据` : "";
				setMsg({ tone: "ok", text: `已导出无状态预设包 ${res.data.filename}（含 ${res.data.modules.length} 个模块准则${red}，不含任何个人记忆与密钥）` });
			};

			const handleImportPreset = async (markdown, dryRun) => {
				setBusy(true);
				const res = await apiJson(POD_PRESETS_IMPORT_ROUTE, {
					method: "POST",
					body: JSON.stringify({ markdown, dryRun, overwrite: presetOverwrite, applyGlobalAgents: false })
				});
				setBusy(false);
				if (!res.ok) {
					setPresetPreview(null);
					setMsg({ tone: "error", text: (res.data?.errors ?? [res.data?.error || "校验失败"]).join("；") });
					return;
				}
				if (dryRun) {
					setPresetPreview(res.data);
					setMsg({ tone: "info", text: `校验通过：${res.data.pack.title}（预览 ${res.data.actions.length} 项动作，定时任务默认暂停）` });
				} else {
					setPresetPreview(null);
					setMsg({ tone: "ok", text: `已导入「${res.data.pack.title}」，所有定时任务均处于暂停态（presets-routines.paused.json）` });
				}
			};

			const handleSaveBridge = async () => {
				setBusy(true);
				const res = await apiJson(POD_BRIDGE_CONFIG_ROUTE, {
					method: "POST",
					body: JSON.stringify(bridgeForm)
				});
				setBusy(false);
				if (!res.ok) {
					setMsg({ tone: "error", text: res.data?.error || "保存失败" });
					return;
				}
				setBridge(res.data.bridge);
				setBridgeForm((cur) => ({ ...cur, webhookUrl: "", secret: "" }));
				setMsg({ tone: "ok", text: "外部 IM 桥接配置已保存（0600 隔离存储，不进入工作区与记忆）" });
			};

			const handleTestBridge = async () => {
				setBusy(true);
				const res = await apiJson(POD_BRIDGE_TEST_ROUTE, { method: "POST" });
				setBusy(false);
				setMsg(res.ok
					? { tone: "ok", text: `测试消息发送成功（${res.data.provider} · HTTP ${res.data.httpStatus}）` }
					: { tone: "error", text: res.data?.error || "连通测试失败" });
			};

			const toggleBridgeEvent = (ev) => {
				setBridgeForm((cur) => {
					const has = cur.events.includes(ev);
					return { ...cur, events: has ? cur.events.filter((x) => x !== ev) : [...cur.events, ev] };
				});
			};

			let panel = null;
			if (tab === "memory") {
				panel = memLoading && !memOverview
					? h("p", { className: "cc-reader-note" }, "正在读取记忆概览…")
					: h("div", { className: "cc-console-body" },
						memOverview?.budget ? h(BudgetGauge, { budget: memOverview.budget, onArchive: handleArchive, archiving }) : null,
						h("div", { className: "cc-console-row" },
							h("span", { style: { fontSize: "12px", opacity: 0.72 } },
								memOverview?.git?.available
									? `Git 演化库已就绪 · 累计 ${memOverview.git.commitCount} 次提交${memOverview.git.dirty ? "（含未拍快照的新改动）" : ""}`
									: "当前宿主机未检测到 git（仍可正常编辑与脱敏）"),
							h("button", { type: "button", className: "cc-wb-btn", onClick: loadMemoryOverview }, "刷新")),
						h("div", { className: "cc-console-grid" },
							(memOverview?.files ?? []).map((f) => h("div", { key: f.name, className: "cc-console-card" },
								h("div", { className: "cc-console-row" },
									h("div", null,
										h("b", { style: { fontSize: "13px", marginRight: "8px" } }, f.name === "INDEX.md" ? "记忆索引 (INDEX.md)" : f.name),
										f.secretCount > 0 ? h("span", { className: "cc-badge", "data-tone": "critical" }, `${f.secretCount} 处疑似密钥`) : null),
									h("div", { className: "cc-console-row" },
										h("small", { style: { opacity: 0.65 } }, `${f.lines} 行 · ${(f.bytes / 1024).toFixed(1)} KB`),
										h("button", {
											type: "button",
											className: "cc-wb-btn",
											onClick: () => {
												onClose();
												onOpenMemory({
													path: `memory/${f.name}`,
													label: f.name === "INDEX.md" ? "记忆索引" : f.name.replace(/\.md$/, ""),
													kind: "memory",
													files: (memOverview?.files ?? []).map((x) => ({
														path: `memory/${x.name}`,
														label: x.name === "INDEX.md" ? "记忆索引" : x.name.replace(/\.md$/, "")
													}))
												});
											}
										}, "预览 / 编辑 / 演化")))))));
			} else if (tab === "sentinel") {
				const meta = sentinelStatusMeta(sentinel?.status);
				panel = sentinelLoading && !sentinel
					? h("p", { className: "cc-reader-note" }, "正在运行零 LLM 只读巡检…")
					: h("div", { className: "cc-console-body" },
						h("div", { className: "cc-console-card" },
							h("div", { className: "cc-console-row" },
								h("div", { className: "cc-console-row" },
									h("span", { className: "cc-badge", "data-tone": meta.tone }, meta.label),
									h("b", { style: { fontSize: "13px" } }, "Sentinel 零模型健康巡检"),
									sentinel?.scannedAt ? h("small", { style: { opacity: 0.6 } }, sentinel.scannedAt.slice(0, 19).replace("T", " ")) : null),
								h("div", { className: "cc-console-row" },
									h("button", { type: "button", className: "cc-wb-btn", disabled: sentinelLoading, onClick: loadSentinel }, sentinelLoading ? "扫描中…" : "重新巡检"),
									h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: busy, onClick: handlePushSentinelToIm }, "推送简报到 IM"))),
							sentinel?.summary
								? h("small", { style: { opacity: 0.72 } },
									`高危 ${sentinel.summary.critical} · 异常 ${sentinel.summary.error} · 警告 ${sentinel.summary.warn} · 提示 ${sentinel.summary.info}（已扫描近 7 天 ${sentinel.ledgerScannedFiles ?? 0} 份账本）`)
								: null),
						(sentinel?.issues ?? []).length === 0
							? h("p", { className: "cc-reader-note" }, "所有检查项健康，未发现异常。")
							: h("div", { className: "cc-console-grid" },
								(sentinel?.issues ?? []).map((issue) => h("div", { key: issue.id, className: "cc-console-card" },
									h("div", { className: "cc-console-row" },
										h("b", { style: { fontSize: "12.5px" } }, issue.title),
										h("span", { className: "cc-badge", "data-tone": issue.severity }, issue.severity.toUpperCase())),
									issue.detail ? h("small", { style: { opacity: 0.78, lineHeight: 1.5 } }, issue.detail) : null))));
			} else if (tab === "presets") {
				panel = h("div", { className: "cc-console-body" },
					h("div", { className: "cc-console-card" },
						h("div", { className: "cc-console-row" },
							h("div", null,
								h("b", { style: { fontSize: "13px", display: "block" } }, "导出无状态场景预设包（单文件 Markdown）"),
								h("small", { style: { opacity: 0.7 } }, "仅导出模块与全局准则；自动脱敏密钥并抹去本机用户名路径，绝不含个人记忆与日志。")),
							h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: busy, onClick: handleExportPreset }, "导出 .md 模板"))),
					h("div", { className: "cc-console-grid" },
						h("b", { style: { fontSize: "12.5px", opacity: 0.8 } }, "内置场景预设包（导入后定时任务一律默认暂停）"),
						presets.map((p) => h("div", { key: p.id, className: "cc-console-card" },
							h("div", { className: "cc-console-row" },
								h("div", null,
									h("b", { style: { fontSize: "13px" } }, p.title),
									h("small", { style: { display: "block", opacity: 0.7 } }, p.description)),
								h("div", { className: "cc-console-row" },
									h("button", {
										type: "button",
										className: "cc-wb-btn",
										onClick: () => { setPresetText(p.markdown); handleImportPreset(p.markdown, true); }
									}, "载入并预览")))))),
					h("div", { className: "cc-console-card" },
						h("b", { style: { fontSize: "12.5px" } }, "导入自定义 Markdown 预设包"),
						h("textarea", {
							className: "cc-wb-textarea",
							style: { minHeight: "150px" },
							value: presetText,
							placeholder: "粘贴 dsh-pod-preset/v1 格式的 Markdown 预设包，或点击上方内置预设包的「载入并预览」…",
							onChange: (event) => { setPresetText(event.target.value); setPresetPreview(null); }
						}),
						h("div", { className: "cc-console-row" },
							h("label", { style: { fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px", cursor: "pointer" } },
								h("input", { type: "checkbox", checked: presetOverwrite, onChange: (e) => setPresetOverwrite(e.target.checked) }),
								"覆盖已存在的模块 AGENTS.md（默认只建缺失）"),
							h("div", { className: "cc-console-row" },
								h("button", { type: "button", className: "cc-wb-btn", disabled: busy || !presetText.trim(), onClick: () => handleImportPreset(presetText, true) }, "安全校验预览"),
								h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: busy || !presetPreview, onClick: () => handleImportPreset(presetText, false) }, "确认导入（定时默认暂停）"))),
						presetPreview
							? h("div", { style: { fontSize: "12px", opacity: 0.85, display: "grid", gap: "4px" } },
								h("b", null, `将执行 ${presetPreview.actions.length} 项操作：`),
								presetPreview.actions.map((a, idx) => h("span", { key: idx }, `· [${a.op}] ${a.path}${a.count ? `（${a.count} 条暂停态定时）` : ""}`)))
							: null));
			} else if (tab === "bridge") {
				const providers = bridge?.providers ?? [];
				const activeProvider = providers.find((p) => p.id === bridgeForm.provider);
				panel = h("div", { className: "cc-console-body" },
					h("div", { className: "cc-console-card" },
						h("div", { className: "cc-console-row" },
							h("b", { style: { fontSize: "13px" } }, "外部 IM 机器人桥接"),
							h("span", { className: "cc-badge", "data-tone": bridge?.enabled ? "ok" : "warn" },
								bridge?.enabled ? "已启用" : bridge?.configured ? "已配置（未启用）" : "未配置")),
						h("small", { style: { opacity: 0.72 } },
							"支持飞书/Lark、企业微信、钉钉、Slack、Discord 与自定义 HTTPS Webhook。凭据独立存于 ~/.dsh/pod-im-bridge.json（0600），外发正文强制密钥脱敏。"),
						h("div", { className: "cc-form-field" },
							h("label", null, "通道类型"),
							h("select", {
								className: "cc-wb-input",
								value: bridgeForm.provider,
								onChange: (e) => setBridgeForm((cur) => ({ ...cur, provider: e.target.value }))
							}, providers.map((p) => h("option", { key: p.id, value: p.id }, p.label)))),
						h("div", { className: "cc-form-field" },
							h("label", null, `Webhook URL（仅允许公网 HTTPS${bridge?.webhookMask ? ` · 当前：${bridge.webhookMask}` : ""}）`),
							h("input", {
								type: "password",
								className: "cc-wb-input",
								value: bridgeForm.webhookUrl,
								placeholder: bridge?.configured ? "留空则保留已保存的 Webhook URL；输入新值将覆盖" : (activeProvider?.placeholder ?? "https://..."),
								onChange: (e) => setBridgeForm((cur) => ({ ...cur, webhookUrl: e.target.value }))
							})),
						activeProvider?.supportsSecret
							? h("div", { className: "cc-form-field" },
								h("label", null, `可选签名密钥 Secret（HMAC-SHA256${bridge?.hasSecret ? " · 已配置" : ""}）`),
								h("input", {
									type: "password",
									className: "cc-wb-input",
									value: bridgeForm.secret,
									placeholder: bridge?.hasSecret ? "留空则保留现有签名密钥" : "如机器人开启了签名校验，请填写 Secret",
									onChange: (e) => setBridgeForm((cur) => ({ ...cur, secret: e.target.value }))
								}))
							: null,
						h("div", { className: "cc-check-row" },
							h("label", null,
								h("input", { type: "checkbox", checked: bridgeForm.enabled, onChange: (e) => setBridgeForm((cur) => ({ ...cur, enabled: e.target.checked })) }),
								"启用外发推送"),
							h("label", null,
								h("input", { type: "checkbox", checked: bridgeForm.events.includes("sentinel_alert"), onChange: () => toggleBridgeEvent("sentinel_alert") }),
								"Sentinel 巡检告警"),
							h("label", null,
								h("input", { type: "checkbox", checked: bridgeForm.events.includes("manual"), onChange: () => toggleBridgeEvent("manual") }),
								"手动推送"),
							h("label", null,
								h("input", { type: "checkbox", checked: bridgeForm.events.includes("digest"), onChange: () => toggleBridgeEvent("digest") }),
								"每日摘要")),
						h("div", { className: "cc-console-row" },
							h("button", { type: "button", className: "cc-wb-btn", disabled: busy || !bridge?.configured, onClick: handleTestBridge }, "发送测试消息"),
							h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: busy, onClick: handleSaveBridge }, busy ? "保存中…" : "保存配置"))));
			} else if (tab === "control") {
				const globalPaused = controlState?.globalPaused === true;
				const waitingItems = collectWaitingItems({ byId, sessionStatusMap, secretRequests: vault.requests, routerId });
				const togglePause = async (scope, modSlug, nextPaused) => {
					setBusy(true);
					const res = await apiJson(POD_CONTROL_PAUSE_ROUTE, {
						method: "POST",
						body: JSON.stringify({ scope, module: modSlug, paused: nextPaused })
					});
					let interrupted = 0;
					if (res.ok && nextPaused && typeof onInterruptWorkers === "function") {
						interrupted = await onInterruptWorkers(byId, scope, modSlug).catch(() => 0);
					}
					setBusy(false);
					if (!res.ok) {
						setMsg({ tone: "error", text: res.data?.error || "切换急停状态失败" });
						return;
					}
					setControlState(res.data.state);
					podLiveStore.setControl(res.data.state);
					const label = scope === "global" ? "全局" : `模块 ${modSlug}`;
					setMsg({
						tone: nextPaused ? "warn" : "ok",
						text: nextPaused
							? `${label}已暂停${interrupted > 0 ? `，并已立即中止 ${interrupted} 个运行中的子智能体` : ""}`
							: `${label}已恢复运行`
					});
				};
				const saveGuardrails = async () => {
					setBusy(true);
					const res = await apiJson(POD_CONTROL_GUARDRAILS_ROUTE, { method: "POST", body: JSON.stringify(guardForm) });
					setBusy(false);
					if (!res.ok) {
						setMsg({ tone: "error", text: res.data?.error || "保存护栏策略失败" });
						return;
					}
					setControlState(res.data.state);
					podLiveStore.setControl(res.data.state);
					setMsg({ tone: "ok", text: "子智能体护栏策略已更新并同步至 .pod-runtime-policy.json" });
				};
				panel = h("div", { className: "cc-console-body" },
					h("div", { className: "cc-console-card" },
						h("div", { className: "cc-console-row" },
							h("div", null,
								h("b", { style: { fontSize: "13px", marginRight: "8px" } }, "全局一键急停（Pause All）"),
								h("span", { className: "cc-badge", "data-tone": globalPaused ? "critical" : "ok" }, globalPaused ? "全局已暂停" : "正常运行中"),
								h("small", { style: { display: "block", opacity: 0.72, marginTop: "3px" } }, "暂停后立即中止在跑的子智能体并停止新派发；完整保留记忆与会话，恢复即续。")),
							h("button", {
								type: "button",
								className: globalPaused ? "cc-wb-btn cc-wb-btn-primary" : "cc-wb-btn cc-wb-btn-danger",
								disabled: busy,
								onClick: () => togglePause("global", null, !globalPaused)
							}, globalPaused ? "恢复全局运行" : "一键全局急停"))),
					h("div", { className: "cc-console-card" },
						h("b", { style: { fontSize: "12.5px" } }, `待你拍板聚合队列（${waitingItems.length}）`),
						waitingItems.length === 0
							? h("small", { style: { opacity: 0.7 } }, "当前所有模块与子智能体都没有阻塞等待人工拍板的事项。")
							: h("div", { className: "cc-console-grid" },
								waitingItems.map((item) => h("div", { key: item.id, className: "cc-console-row" },
									h("div", null,
										h("b", { style: { fontSize: "12.5px", display: "block" } }, item.title),
										h("small", { style: { opacity: 0.7 } }, item.sub)),
									h("button", {
										type: "button",
										className: "cc-wb-btn",
										onClick: () => {
											if (item.kind === "secret") setTab("secrets");
											else if (item.sessionId) { onClose(); onOpenSession?.(item.sessionId); }
										}
									}, item.kind === "secret" ? "去填写密文" : "直达会话"))))),
					h("div", { className: "cc-console-card" },
						h("b", { style: { fontSize: "12.5px" } }, "按模块暂停 / 恢复"),
						h("div", { className: "cc-console-grid" },
							MODULE_CATALOG.map((mod) => {
								const slug = moduleSlugOf(mod.dir, MAIN_DIR) ?? mod.name.toLowerCase();
								const modPaused = Boolean(controlState?.pausedModules?.[slug]);
								return h("div", { key: mod.name, className: "cc-console-row" },
									h("div", null,
										h("b", { style: { fontSize: "12.5px", marginRight: "6px" } }, mod.name),
										mod.desc ? h("small", { style: { opacity: 0.65, marginRight: "8px" } }, mod.desc) : null,
										h("span", { className: "cc-badge", "data-tone": globalPaused || modPaused ? "warn" : "ok" },
											globalPaused ? "随全局暂停" : modPaused ? "已暂停" : "运行中")),
									h("button", {
										type: "button",
										className: modPaused ? "cc-wb-btn cc-wb-btn-primary" : "cc-wb-btn",
										disabled: busy || globalPaused,
										onClick: () => togglePause("module", slug, !modPaused)
									}, modPaused ? "恢复模块" : "暂停模块"));
							}))),
					h("div", { className: "cc-console-card" },
						h("b", { style: { fontSize: "12.5px" } }, "子智能体运行时护栏"),
						h("div", { className: "cc-console-row" },
							h("label", { style: { fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" } },
								"连续无进展熔断次数：",
								h("input", {
									type: "number",
									min: 1,
									max: 10,
									className: "cc-wb-input",
									style: { width: "70px", flex: "0 0 auto" },
									value: guardForm.maxStallContinuations,
									onChange: (e) => setGuardForm((c) => ({ ...c, maxStallContinuations: Number(e.target.value) || 2 }))
								})),
							h("label", { style: { fontSize: "12px", display: "inline-flex", alignItems: "center", gap: "6px" } },
								"同一错误熔断次数：",
								h("input", {
									type: "number",
									min: 2,
									max: 10,
									className: "cc-wb-input",
									style: { width: "70px", flex: "0 0 auto" },
									value: guardForm.maxIdenticalErrors,
									onChange: (e) => setGuardForm((c) => ({ ...c, maxIdenticalErrors: Number(e.target.value) || 3 }))
								}))),
						h("div", { className: "cc-check-row" },
							h("label", null,
								h("input", { type: "checkbox", checked: guardForm.parentDecidesNonRedline, onChange: (e) => setGuardForm((c) => ({ ...c, parentDecidesNonRedline: e.target.checked })) }),
								"分级拍板（非红线由父会话代答）"),
							h("label", null,
								h("input", { type: "checkbox", checked: guardForm.untrustedInputDemotion, onChange: (e) => setGuardForm((c) => ({ ...c, untrustedInputDemotion: e.target.checked })) }),
								"外部不可信源自动降权"),
							h("label", null,
								h("input", { type: "checkbox", checked: guardForm.coalesceWakes, onChange: (e) => setGuardForm((c) => ({ ...c, coalesceWakes: e.target.checked })) }),
								"合并收割唤醒（减少碎片回报）")),
						h("div", { className: "cc-console-row" },
							h("small", { style: { opacity: 0.68 } }, "策略同步写入 ~/work/.pod-runtime-policy.json"),
							h("button", { type: "button", className: "cc-wb-btn cc-wb-btn-primary", disabled: busy, onClick: saveGuardrails }, busy ? "保存中…" : "保存护栏策略"))));
			} else if (tab === "secrets") {
				const handleSaveSecret = async (payload) => {
					setBusy(true);
					const res = await apiJson(POD_SECRETS_SET_ROUTE, { method: "POST", body: JSON.stringify(payload) });
					setBusy(false);
					if (!res.ok) {
						setMsg({ tone: "error", text: res.data?.error || "加密保存失败" });
						return false;
					}
					setMsg({ tone: "ok", text: `密文 ${res.data.secret.id}（v${res.data.secret.version}）已 AES-256-GCM 加密入库，不会进入模型对话上下文` });
					await loadVault();
					return true;
				};
				const handleRevoke = async (id) => {
					if (confirmRevokeId !== id) {
						setConfirmRevokeId(id);
						return;
					}
					setBusy(true);
					const res = await apiJson(POD_SECRETS_REVOKE_ROUTE, { method: "POST", body: JSON.stringify({ id }) });
					setBusy(false);
					setConfirmRevokeId(null);
					if (!res.ok) {
						setMsg({ tone: "error", text: res.data?.error || "撤销失败" });
						return;
					}
					setMsg({ tone: "warn", text: `已立即擦除密文 ${id} 并递增版本号，旧引用即时失效` });
					loadVault();
				};
				const handleDismissReq = async (id) => {
					setBusy(true);
					await apiJson(POD_SECRETS_DISMISS_ROUTE, { method: "POST", body: JSON.stringify({ id }) });
					setBusy(false);
					loadVault();
				};
				panel = h("div", { className: "cc-console-body" },
					vault.requests.length > 0
						? h("div", { className: "cc-console-grid" },
							h("b", { style: { fontSize: "12.5px" } }, `待填写密文申请单（${vault.requests.length}）`),
							vault.requests.map((req) => h("div", { key: req.id, className: "cc-console-card" },
								h("div", { className: "cc-console-row" },
									h("b", { style: { fontSize: "13px" } }, `${req.label} (${req.id})`),
									h("span", { className: "cc-badge", "data-tone": "warn" }, `来自 ${req.requestedBy}`)),
								req.reason ? h("small", { style: { opacity: 0.78 } }, req.reason) : null,
								h("small", { style: { opacity: 0.65 } },
									`${req.envVar ? `环境变量：${req.envVar} · ` : ""}允许域名：${req.allowedHosts.length > 0 ? req.allowedHosts.join(", ") : "未限定（仅 CLI 注入）"}`),
								h("div", { className: "cc-console-row" },
									h("input", {
										type: "password",
										className: "cc-wb-input",
										value: reqValues[req.id] ?? "",
										placeholder: "在此输入密文（仅加密存宿主机，不进聊天上下文）",
										onChange: (e) => setReqValues((cur) => ({ ...cur, [req.id]: e.target.value }))
									}),
									h("button", { type: "button", className: "cc-wb-btn", disabled: busy, onClick: () => handleDismissReq(req.id) }, "忽略"),
									h("button", {
										type: "button",
										className: "cc-wb-btn cc-wb-btn-primary",
										disabled: busy || !(reqValues[req.id] ?? "").trim(),
										onClick: async () => {
											const ok = await handleSaveSecret({
												id: req.id,
												label: req.label,
												envVar: req.envVar,
												allowedHosts: req.allowedHosts,
												value: reqValues[req.id]
											});
											if (ok) setReqValues((cur) => ({ ...cur, [req.id]: "" }));
										}
									}, "加密入库")))))
						: null,
					h("div", { className: "cc-console-card" },
						h("b", { style: { fontSize: "13px" } }, "新增 / 轮换密文（AES-256-GCM 宿主隔离）"),
						h("small", { style: { opacity: 0.72 } }, "密文独立加密存于 ~/.dsh/pod-secrets.vault.json（0600），通过宿主代理（secret_http / lib/secret-exec.js）注入，模型永远看不到明文。"),
						h("div", { className: "cc-console-row" },
							h("input", {
								type: "text",
								className: "cc-wb-input",
								value: secretForm.id,
								placeholder: "密文 ID（如 openai-api-key）",
								onChange: (e) => setSecretForm((c) => ({ ...c, id: e.target.value }))
							}),
							h("input", {
								type: "text",
								className: "cc-wb-input",
								value: secretForm.label,
								placeholder: "显示名称（可选）",
								onChange: (e) => setSecretForm((c) => ({ ...c, label: e.target.value }))
							})),
						h("div", { className: "cc-console-row" },
							h("input", {
								type: "text",
								className: "cc-wb-input",
								value: secretForm.envVar,
								placeholder: "环境变量名（可选，如 OPENAI_API_KEY）",
								onChange: (e) => setSecretForm((c) => ({ ...c, envVar: e.target.value }))
							}),
							h("input", {
								type: "text",
								className: "cc-wb-input",
								value: secretForm.allowedHosts,
								placeholder: "允许域名白名单（逗号分隔，如 api.openai.com）",
								onChange: (e) => setSecretForm((c) => ({ ...c, allowedHosts: e.target.value }))
							})),
						h("div", { className: "cc-console-row" },
							h("input", {
								type: "password",
								className: "cc-wb-input",
								value: secretForm.value,
								placeholder: "输入密文值（保存后界面立即清空且永不回显）",
								onChange: (e) => setSecretForm((c) => ({ ...c, value: e.target.value }))
							}),
							h("button", {
								type: "button",
								className: "cc-wb-btn cc-wb-btn-primary",
								disabled: busy || !secretForm.id.trim() || !secretForm.value,
								onClick: async () => {
									const ok = await handleSaveSecret(secretForm);
									if (ok) setSecretForm({ id: "", label: "", envVar: "", allowedHosts: "", value: "" });
								}
							}, busy ? "入库中…" : "加密保存"))),
					h("div", { className: "cc-console-grid" },
						h("b", { style: { fontSize: "12.5px", opacity: 0.8 } }, `已托管密文（${vault.secrets.length}）`),
						vault.secrets.length === 0
							? h("p", { className: "cc-reader-note" }, "暂无已存密文。")
							: vault.secrets.map((s) => h("div", { key: s.id, className: "cc-console-card" },
								h("div", { className: "cc-console-row" },
									h("div", null,
										h("b", { style: { fontSize: "13px", marginRight: "8px" } }, `${s.label} (${s.id})`),
										h("span", { className: "cc-badge", "data-tone": s.revoked ? "error" : "ok" }, s.revoked ? `已撤销 · v${s.version}` : `生效中 · v${s.version}`)),
									h("div", { className: "cc-console-row" },
										h("button", {
											type: "button",
											className: "cc-wb-btn",
											onClick: () => setSecretForm({ id: s.id, label: s.label, envVar: s.envVar, allowedHosts: (s.allowedHosts ?? []).join(", "), value: "" })
										}, "轮换"),
										!s.revoked
											? h("button", {
												type: "button",
												className: confirmRevokeId === s.id ? "cc-wb-btn cc-wb-btn-danger" : "cc-wb-btn",
												disabled: busy,
												onClick: () => handleRevoke(s.id)
											}, confirmRevokeId === s.id ? "再次点击确认撤销" : "撤销")
											: null)),
								h("small", { style: { opacity: 0.7 } },
									`${s.envVar ? `ENV: ${s.envVar} · ` : ""}Hosts: ${s.allowedHosts.length > 0 ? s.allowedHosts.join(", ") : "无 HTTP 白名单"}${s.lastUsedAt ? ` · 最近使用 ${s.lastUsedAt.slice(0, 16).replace("T", " ")}` : ""}`)))));
			}

			return ReactDOM.createPortal(h("div", { className: "cc-reader-mask cc-mask-top", onPointerDown: (event) => {
				if (event.target === event.currentTarget) onClose();
			} },
				h("section", { className: "cc-reader cc-console", role: "dialog", "aria-modal": true, "aria-label": "Pod 控制台" },
					h("header", null,
						h("b", null, "Pod 控制台"),
						h("small", null, "记忆演化 · 巡检 · 调度急停 · 密文保险箱 · 预设包 · IM 桥接"),
						h("div", { className: "cc-wb-tabs", role: "tablist", "aria-label": "控制台页签", style: { gridRow: "1 / 3", gridColumn: 2 } },
							CONSOLE_TABS.map((t) => h("button", {
								key: t.id,
								type: "button",
								role: "tab",
								"aria-selected": tab === t.id,
								onClick: () => setTab(t.id)
							}, t.label))),
						h("button", { type: "button", className: "cc-icon-btn cc-reader-close", "aria-label": "关闭", title: "关闭", onClick: onClose }, "×")),
					msg ? h("div", { className: "cc-wb-banner", "data-tone": msg.tone }, h("span", null, msg.text)) : null,
					panel)), document.body);
		}

		function SideFoot({ wide, theme, subscribeTheme, openSettings, openSession, onInterruptWorkers, files, useSessions, useSessionStatus }) {
			const scheme = useSyncExternalStore(subscribeTheme, () => theme.getTheme().active.colorScheme);
			const skin = useSyncExternalStore(skinStore.subscribe, skinStore.get);
			const profileName = useSyncExternalStore(profileStore.subscribe, profileStore.get);
			const byId = typeof useSessions === "function" ? useSessions((s) => s.byId) : null;
			const sessionStatusMap = typeof useSessionStatus === "function" ? useSessionStatus((s) => s) : null;
			const routerId = byId ? pickRouterId(byId) : null;
			const themeBtnRef = useRef(null);
			const [menuAnchor, setMenuAnchor] = useState(null);
			const [menuView, setMenuView] = useState("main");
			const [gate, setGate] = useState(null);
			const [listing, setListing] = useState(null);
			const [doc, setDoc] = useState(null);
			const [finder, setFinder] = useState(null); // { open, scope, query }；关掉阅读页后回到同一次搜索
			const [corpus, setCorpus] = useState({ status: "loading", docs: [] });
			const [consoleState, setConsoleState] = useState({ open: false, tab: "memory" });
			const finderOpen = finder?.open === true;
			useEffect(() => podLiveStore.registerConsoleOpener((nextTab) => setConsoleState({ open: true, tab: nextTab || "memory" })), []);
			const probe = (onGate) => {
				let open = true;
				const controller = new AbortController();
				const timer = setTimeout(() => controller.abort(), GATE_PROBE_MS);
				probeGate(controller.signal).then((next) => {
					if (open) onGate(next);
				});
				return () => {
					open = false;
					clearTimeout(timer);
					controller.abort();
				};
			};
			// 挂上时探一次登录插件，左下角先显示登录用户名；每次打开菜单再探一次（改了用户名、退出登录后跟着变）
			useEffect(() => probe(setGate), []);
			useEffect(() => {
				if (menuAnchor === null) return void 0;
				return probe(setGate);
			}, [menuAnchor]);
			useEffect(() => {
				if (menuView !== "ledger" && menuView !== "memory") return void 0;
				const sessionId = routerId ?? knownRouterId;
				if (sessionId === null || files === undefined) {
					setListing({ status: "no-router", files: [] });
					return void 0;
				}
				let open = true;
				setListing({ status: "loading", files: [] });
				const folder = menuView === "ledger" ? LEDGER_FOLDER : MEMORY_FOLDER;
				listFolder(files, sessionId, folder).then((entries) => {
					if (!open) return;
					const now = new Date();
					setListing({ status: "ok", files: menuView === "ledger" ? pickLedgerDays(entries, now) : pickRecentMemories(entries, now) });
				}, (error) => {
					console.error(`pod-ui: 读 ${folder} 失败`, error);
					if (open) setListing({ status: "error", files: [] });
				});
				return () => {
					open = false;
				};
			}, [menuView, routerId, files]);
			useEffect(() => {
				if (!finderOpen) return void 0;
				const sessionId = routerId ?? knownRouterId;
				if (sessionId === null || files === undefined) {
					setCorpus({ status: "no-router", docs: [] });
					return void 0;
				}
				const controller = new AbortController();
				setCorpus((current) => current.status === "ok" ? current : { status: "loading", docs: [] });
				loadCorpus(files, sessionId, controller.signal).then((docs) => {
					if (!controller.signal.aborted) setCorpus((current) => current.status === "ok" && current.docs === docs ? current : { status: "ok", docs });
				}, (error) => {
					if (controller.signal.aborted) return;
					console.error("pod-ui: 读账本和记忆失败", error);
					setCorpus({ status: "error", docs: [] });
				});
				return () => controller.abort();
			}, [finderOpen, routerId, files]);
			const closeFinder = useCallback(() => setFinder((current) => current === null ? null : { ...current, open: false, query: "" }), []);
			const changeFinder = useCallback((patch) => setFinder((current) => current === null ? current : { ...current, ...patch }), []);
			const handleDocUpdated = useCallback((targetPath, nextText) => {
				setDoc((current) => current?.path === targetPath ? { ...current, text: nextText, error: false } : current);
			}, []);
			if (wide === false) return null;
			const owner = ownerIdentity(profileName, gate);
			const dark = scheme === "dark";
			const label = dark ? "切换到浅色" : "切换到深色";
			const toggleTheme = (originEl) => {
				const nextScheme = dark ? "light" : "dark";
				themePour.pour({
					originEl,
					direction: nextScheme,
					applyTheme: () => theme.setTheme(nextScheme)
				});
			};
			// 主题只换皮肤（Glow ↔ 经典），浅色/深色不变，也用同一个注水动画
			const pickSkin = (id) => {
				const next = skinOfChoice(id);
				if (next === skin) return;
				themePour.pour({
					originEl: themeBtnRef.current,
					direction: dark ? "dark" : "light",
					applyTheme: () => skinStore.set(next)
				});
			};
			const openDoc = (file) => {
				const sessionId = routerId ?? knownRouterId;
				const memName = memoryFileNameFromPath(file.path);
				setMenuAnchor(null);
				setDoc((current) => ({ kind: file.kind ?? current?.kind, files: file.files ?? current?.files ?? [], terms: file.terms ?? current?.terms ?? [], title: file.label, path: file.path, text: null, error: false }));
				if (memName !== null) {
					apiJson(`${POD_MEMORY_FILE_ROUTE}?name=${encodeURIComponent(memName)}`).then((res) => {
						if (res.ok) setDoc((current) => current?.path === file.path ? { ...current, text: res.data.text } : current);
						else setDoc((current) => current?.path === file.path ? { ...current, error: true } : current);
					});
					return;
				}
				files.read(sessionId, file.path, {}).then((result) => {
					const page = unwrap(result, `读 ${file.path}`);
					setDoc((current) => current?.path === file.path ? { ...current, text: page.text } : current);
				}).catch((error) => {
					console.error(`pod-ui: 读 ${file.path} 失败`, error);
					setDoc((current) => current?.path === file.path ? { ...current, error: true } : current);
				});
			};
			const actions = {
				theme: () => setMenuView("theme"),
				ledger: () => setMenuView("ledger"),
				memory: () => setMenuView("memory"),
				search: () => {
					setMenuAnchor(null);
					setFinder({ open: true, scope: menuView === "ledger" || menuView === "memory" ? menuView : "all", query: "" });
				},
				console: () => {
					setMenuAnchor(null);
					setConsoleState({ open: true, tab: "memory" });
				},
				back: () => setMenuView("main"),
				settings: () => openSettings?.(),
				password: () => openSettingsSection(openSettings, GATE_ACCOUNT_SECTION),
				logout: submitGateLogout
			};
			const listed = menuView === "theme"
				? themeMenuItems({ skin })
				: menuView === "ledger" || menuView === "memory"
					? fileMenuItems(menuView, listing)
					: accountMenuItems({ skin, gate });
			const onSelect = (item) => {
				if (item.id.startsWith("theme-")) return () => pickSkin(item.id);
				if (item.id.startsWith("open:")) {
					const file = listing?.files.find((f) => `open:${f.path}` === item.id);
					return () => file && openDoc({ ...file, kind: menuView, files: listing.files });
				}
				return actions[item.id] ?? (() => {});
			};
			const items = listed.map((item) => item === "sep" ? item : { ...item, onSelect: onSelect(item) });
			return h("div", { className: "cc-foot" },
				h("button", {
					type: "button",
					className: "cc-me-btn",
					"aria-haspopup": "menu",
					"aria-expanded": menuAnchor !== null,
					title: "账号与设置",
					onClick: (event) => {
						setMenuView("main");
						setMenuAnchor(menuAnchor === null ? event.currentTarget : null);
					}
				},
					h("span", { className: "cc-me-av", "aria-hidden": true }, owner.initials),
					h("span", { className: "cc-me-name" }, owner.name)),
				h("button", { ref: themeBtnRef, type: "button", className: "cc-icon-btn", "aria-label": label, title: label, onClick: () => toggleTheme(themeBtnRef.current) }, dark ? MOON_ICON : SUN_ICON),
				h(PopMenu, { anchor: menuAnchor, onClose: () => setMenuAnchor(null), items, placement: "up", className: "cc-menu-compact" }),
				h(DocFinder, {
					finder,
					corpus,
					onChange: changeFinder,
					onClose: closeFinder,
					onPick: (hit, hits, terms) => {
						setFinder((current) => current === null ? null : { ...current, open: false });
						openDoc({ path: hit.path, label: hit.label, kind: "search", files: hits.map(({ path, label, hint }) => ({ path, label, hint })), terms });
					}
				}),
				h(PodConsole, {
					open: consoleState.open,
					initialTab: consoleState.tab,
					onClose: () => setConsoleState((cur) => ({ ...cur, open: false })),
					onOpenMemory: openDoc,
					onOpenSession: openSession,
					byId,
					sessionStatusMap,
					routerId,
					onInterruptWorkers
				}),
				h(ReadOnlyReader, {
					doc,
					onClose: () => {
						if (doc?.kind === "search") setFinder((current) => current === null ? null : { ...current, open: true });
						setDoc(null);
					},
					onOpen: openDoc,
					onDocUpdated: handleDocUpdated
				}));
		}

		/** 设置 →「个人资料」：改左下角显示的名字（只存本机，不碰登录账号）。 */
		function ProfileSection() {
			const saved = useSyncExternalStore(profileStore.subscribe, profileStore.get);
			const [draft, setDraft] = useState(saved);
			const [gate, setGate] = useState(null);
			useEffect(() => {
				const controller = new AbortController();
				probeGate(controller.signal).then(setGate);
				return () => controller.abort();
			}, []);
			useEffect(() => setDraft(saved), [saved]);
			const preview = ownerIdentity(draft, gate);
			const fallback = ownerIdentity("", gate).name;
			const dirty = normalizeDisplayName(draft) !== saved;
			return h("div", { className: "cc-profile" },
				h("div", { className: "cc-profile-card" },
					h("span", { className: "cc-me-av", "aria-hidden": true }, preview.initials),
					h("div", null, h("b", null, preview.name), h("small", null, "显示在左下角"))),
				h("label", { className: "cc-profile-field" },
					h("span", null, "用户名"),
					h("input", {
						type: "text",
						value: draft,
						maxLength: PROFILE_NAME_MAX * 2,
						placeholder: fallback,
						onChange: (event) => setDraft(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Enter" && dirty) profileStore.set(draft);
						}
					}),
					h("small", null, `留空则用${gate?.installed && gate.authenticated && gate.name ? "登录用户名" : "默认名字"}「${fallback}」；只保存在这台设备上。`)),
				h("div", { className: "cc-profile-actions" },
					h("button", { type: "button", className: "cc-profile-save", disabled: !dirty, onClick: () => profileStore.set(draft) }, "保存"),
					saved !== "" ? h("button", { type: "button", className: "cc-profile-reset", onClick: () => profileStore.set("") }, "恢复默认") : null));
		}

		function ConversationPet({ useSessions, useSessionStatus, openSession, sessionId, work, progress, helpers, pending, failed }) {
			const anchorRef = useRef(null);
			const petRef = useRef(null);
			const [position, setPosition] = useState(null);
			const [activity, setActivity] = useState(() => readMascotActivity(guideStorage()));
			const [menuAnchor, setMenuAnchor] = useState(null);
			const closeMenu = useCallback(() => setMenuAnchor(null), []);
			const byId = typeof useSessions === "function" ? useSessions((s) => s.byId) : null;
			const sessionStatusMap = typeof useSessionStatus === "function" ? useSessionStatus((s) => s) : null;
			const museTasks = useMuseTasks(null);
			const live = useSyncExternalStore(podLiveStore.subscribe, podLiveStore.get);
			const routerId = byId ? pickRouterId(byId) : null;
			const waitingItems = collectWaitingItems({
				byId: byId ?? {},
				sessionStatusMap,
				museTasks,
				secretRequests: live.secretRequests,
				routerId
			});
			const globalPaused = live.control?.globalPaused === true;
			const { value: setupStatus } = useSetupStatusState();
			const companionName = typeof setupStatus?.companionName === "string" && setupStatus.companionName.trim() !== ""
				? setupStatus.companionName.trim()
				: "星铃";
			const [state] = useRouterStatus(useSessions, true, "current");
			const presentation = chatPetPresentation(state, activity);
			const wasBusyRef = useRef(presentation.busy);
			useEffect(() => {
				const wasBusy = wasBusyRef.current;
				wasBusyRef.current = presentation.busy;
				if (wasBusy && !presentation.busy) void loadSetupStatus();
			}, [presentation.busy]);
			const label = chatPetBubble(state, activity, {
				work, progress, helpers, pending, failed,
				waitingCount: waitingItems.length,
				globalPaused
			});
			const alertTone = globalPaused ? "paused" : waitingItems.length > 0 ? "waiting" : undefined;
			const menuItems = [];
			if (globalPaused) {
				menuItems.push({
					label: "恢复全局运行",
					hint: "解除急停",
					onSelect: () => {
						apiJson(POD_CONTROL_PAUSE_ROUTE, { method: "POST", body: JSON.stringify({ scope: "global", paused: false }) }).then((res) => {
							if (res.ok && res.data?.state) podLiveStore.setControl(res.data.state);
						});
					}
				});
			}
			for (const item of waitingItems.slice(0, 6)) {
				menuItems.push({
					label: item.title,
					hint: item.kind === "secret" ? "填写密文" : "去处理",
					onSelect: () => {
						if (item.kind === "secret") podLiveStore.openConsole("secrets");
						else if (item.sessionId && typeof openSession === "function") {
							endPending();
							openSession(item.sessionId);
						}
					}
				});
			}
			if (menuItems.length > 0) menuItems.push("sep");
			for (const [key, actLabel] of Object.entries(MASCOT_ACTIVITIES)) {
				menuItems.push({
					label: actLabel,
					checked: key === activity,
					hint: "空闲形态",
					onSelect: () => {
						setActivity(key);
						saveMascotActivity(guideStorage(), key);
					}
				});
			}
			useLayoutEffect(() => {
				const anchor = anchorRef.current;
				const header = anchor?.closest('[data-slot="conversation.session.header"]')?.parentElement;
				let panel = header ?? anchor?.closest('[data-slot="main"]');
				// 原生首页的 main 是 display: contents：沿着锚点所在分支找到真实布局盒子。
				while (panel && panel.getBoundingClientRect().width === 0) {
					panel = [...panel.children].find((child) => child.contains(anchor)) ?? null;
				}
				if (!panel) return;
				let flow = findFlow(anchor);
				header?.setAttribute("data-cc-pet-header", "");
				flow?.setAttribute("data-cc-pet-flow", "");
				let frame = 0;
				const update = () => {
					if (flow === null || !flow.isConnected) {
						flow = findFlow(anchor);
						flow?.setAttribute("data-cc-pet-flow", "");
					}
					const r = panel.getBoundingClientRect();
					const next = { left: r.left + r.width / 2, top: r.top + 2 };
					setPosition((prev) => prev?.left === next.left && prev?.top === next.top ? prev : next);
					if (petRef.current) {
						const rect = petRef.current.getBoundingClientRect();
						// 标题栏下方才是原生消息视口，裁掉的部分不能触发淡化。
						const viewport = { left: 0, right: innerWidth, top: header ? r.bottom : 0, bottom: innerHeight };
						for (const message of flow?.querySelectorAll('[data-chat-flow-kind]') ?? []) {
							// 只淡化最外层消息一次，避免嵌套工具卡片透明度叠乘。
							if (message.parentElement?.closest('[data-chat-flow-kind]')) continue;
							message.toggleAttribute("data-cc-pet-dimmed", petOverlaps(rect, [message.getBoundingClientRect()], viewport));
						}
					}
				};
				const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(update); };
				const observer = new ResizeObserver(schedule);
				observer.observe(panel);
				observer.observe(document.body);
				if (petRef.current) observer.observe(petRef.current);
				const changes = new MutationObserver(schedule);
				if (flow) changes.observe(flow, { childList: true, subtree: true, characterData: true });
				window.addEventListener("resize", schedule);
				document.addEventListener("scroll", schedule, true);
				// 头部高度变化后在绘制前同步位置，不能留一帧旧气泡压进新消息视口。
				update();
				return () => {
					observer.disconnect(); changes.disconnect(); cancelAnimationFrame(frame);
					header?.removeAttribute("data-cc-pet-header");
					flow?.removeAttribute("data-cc-pet-flow");
					for (const message of flow?.querySelectorAll('[data-cc-pet-dimmed]') ?? []) message.removeAttribute("data-cc-pet-dimmed");
					window.removeEventListener("resize", schedule);
					document.removeEventListener("scroll", schedule, true);
				};
			}, [sessionId, presentation.activity, position !== null]);
			return h(Fragment, null,
				h("span", { ref: anchorRef, "aria-hidden": true, "data-cc-pet-anchor": sessionId !== undefined ? "" : undefined }),
				position && ReactDOM.createPortal(h("div", {
					ref: petRef, className: "cc-chat-pet", style: position, "data-activity": presentation.activity,
					"data-session": sessionId !== undefined || undefined,
					"data-busy": presentation.busy || undefined,
					"data-alert": alertTone
				},
				h("div", { className: "cc-chat-pet-art", "aria-hidden": true },
					presentation.activity === "auto" ? h(Mascot, { state: "idle", height: 116 })
						: h("img", { src: ASSETS[`xingling-activity-${presentation.activity}`], alt: "", draggable: false })),
				h("button", {
					type: "button", className: "cc-chat-pet-label", title: label,
					"aria-label": waitingItems.length > 0 ? `${companionName}：${label}，查看待拍板事项或切换空闲形态` : `${companionName}：${label}，切换空闲形态`,
					"aria-haspopup": "menu", "aria-expanded": menuAnchor !== null,
					onClick: (event) => setMenuAnchor(menuAnchor ? null : event.currentTarget)
				}, h("span", { "aria-live": "polite" }, `${companionName} · ${label}`), h("span", { "aria-hidden": true }, "⌄")),
				h(PopMenu, { anchor: menuAnchor, onClose: closeMenu, fitViewport: true, items: menuItems })), document.body));
		}

		/** 会话头部：主区域会话统一只显示顶部星铃（侧栏已标明当前会话/模块），仅右栏 Worker 子会话保留头像与标题。 */
		function SessionHead({ sessionId, useSessions, useChat, useSessionStatus, useSession, openSession }) {
			usePodConfig();
			const summary = useSessions((s) => s.byId?.[sessionId]);
			const workers = useSessions((s) => {
				let count = 0;
				for (const child of Object.values(s.byId ?? {})) if (child?.parentId === sessionId && child.running === true) count += 1;
				return count;
			});
			const [routerState, routerPulse] = useRouterStatus(useSessions, true);
			const geminiOwner = useSessions((s) => geminiOwnerOf(sessionId, s.byId));
			const gemini = geminiBusyCount(geminiOwner, useGeminiTasks(null));
			const showMuse = useSessions((s) => museVisible(sessionId, s.byId));
			const muse = museBusyCount(showMuse, useMuseTasks(null));
			useModuleStatus();
			const submission = typeof useSession === "function" ? useSession((snapshot) => snapshot?.pendingSubmissions?.findLast((entry) => entry.placement === "transcript")) : undefined;
			const work = typeof useChat === "function" ? useChat((snapshot) => chatPetWork(snapshot?.legacy, summary?.running === true, submission)) : "";
			const pending = typeof useSessionStatus === "function" ? useSessionStatus((snapshot) => Boolean(snapshot.get(sessionId)?.pendingInteraction)) : false;
			const failed = typeof useSession === "function" ? useSession((snapshot) => Boolean(snapshot?.lastAgentError || snapshot?.promptError)) : false;
			if (summary == null || summary.blank === true) return null;
			const isSubagent = summary.origin === "subagent";
			// Router 派完 Worker / Gemini / Muse 会先收尾这一轮，等它们回来再接着干；这段时间它自己不在运行，但不能显示「空闲」
			const running = summary.running === true || workers > 0 || gemini > 0 || muse > 0;
			const status = oneLineStatus(summary, running, helperText(workers, gemini, muse), "Worker 会话");
			return h("span", { className: "cc-head" },
				!isSubagent && h(ConversationPet, {
					key: sessionId, sessionId, useSessions, useSessionStatus, openSession, work, pending, failed,
					progress: running ? oneLineStatus(summary, true, "", "") : "",
					helpers: helperText(workers, gemini, muse)
				}),
				isSubagent && h(SessionAvatar, { id: sessionId, isRouter: false, running, routerState, routerPulse }),
				isSubagent && h("span", { className: "cc-head-t" },
					h("b", null, summary.displayTitle),
					h("small", { "data-running": running || undefined }, status)));
		}

		// ---- 输入框上沿：吉祥物 + Worker 气泡 ----
		function findCard(anchor) {
			let node = anchor?.parentElement ?? null;
			while (node !== null && node !== document.body) {
				const card = node.querySelector("[data-composer-card]");
				if (card !== null) return card;
				node = node.parentElement;
			}
			return null;
		}

		/** 和输入框卡片同一列的对话流容器（右栏里的 Worker 记录也有流，不能碰）。 */
		function findFlow(card) {
			let node = card?.parentElement ?? null;
			while (node !== null && node !== document.body) {
				const flow = node.querySelector("[data-chat-flow]");
				if (flow !== null) return flow;
				node = node.parentElement;
			}
			return null;
		}

		/**
		 * Track the composer card's viewport rect so the fixed overlay follows layout changes.
		 * `tracking`（有气泡时）改为逐帧跟随：卡片会因停靠带、任务条出现而移动，且尺寸不变，ResizeObserver 捕捉不到。
		 */
		function useCardRect(anchorRef, tracking) {
			const [rect, setRect] = useState(null);
			useLayoutEffect(() => {
				let card = findCard(anchorRef.current);
				const update = () => {
					if (card === null || !card.isConnected) card = findCard(anchorRef.current);
					if (card === null) {
						setRect(null);
						return;
					}
					const r = card.getBoundingClientRect();
					// 输入框刚挂载尚未完成布局时宽高或 top 可能为 0，跳过该帧避免引导卡闪跳
					if (r.width < 120 || r.height < 24 || r.top <= 0) return;
					// 输入框根节点撑满对话列，用它算卡片左侧还有多少空白
					const column = card.parentElement?.getBoundingClientRect() ?? r;
					const next = { card, left: r.left, top: r.top, bottom: r.bottom, width: r.width, gutter: r.left - column.left };
					setRect((prev) => prev !== null && ["card", "left", "top", "bottom", "width", "gutter"].every((k) => prev[k] === next[k]) ? prev : next);
				};
				update();
				const observer = new ResizeObserver(update);
				if (card !== null) observer.observe(card);
				if (card?.parentElement) observer.observe(card.parentElement);
				observer.observe(document.body);
				window.addEventListener("resize", update);
				const timer = setInterval(update, CARD_POLL_MS);
				let frame = 0;
				const follow = () => {
					update();
					frame = requestAnimationFrame(follow);
				};
				if (tracking) frame = requestAnimationFrame(follow);
				return () => {
					observer.disconnect();
					window.removeEventListener("resize", update);
					clearInterval(timer);
					cancelAnimationFrame(frame);
				};
			}, [anchorRef, tracking]);
			return rect;
		}

		/** 等输入框坐标连续两帧不再漂移再放行引导卡首次入场，入场后平滑跟随、不再回藏。 */
		function useStableRect(rect, active) {
			const [ready, setReady] = useState(false);
			const hasRect = rect !== null;
			const key = rect == null ? "" : `${Math.round(rect.left)}:${Math.round(rect.top)}:${Math.round(rect.width)}`;
			useEffect(() => {
				if (!active) {
					setReady(false);
					return void 0;
				}
				if (ready || key === "") return void 0;
				let cancelled = false;
				let frame1 = 0;
				let frame2 = 0;
				frame1 = requestAnimationFrame(() => {
					frame2 = requestAnimationFrame(() => {
						if (!cancelled) setReady(true);
					});
				});
				return () => {
					cancelled = true;
					cancelAnimationFrame(frame1);
					cancelAnimationFrame(frame2);
				};
			}, [active, key, ready]);
			useEffect(() => {
				if (!active || !hasRect || ready) return void 0;
				const timer = setTimeout(() => setReady(true), 280);
				return () => clearTimeout(timer);
			}, [active, hasRect, ready]);
			return active && ready && hasRect;
		}

		// ---- 工作流成员显示名 ----
		// workflow-ptc 给子会话的 label 固定是「<工作流名> child <序号>」；脚本里起的成员名（如「文件体检」）
		// 只在父会话的 tool-workflow/agent-start 事件里。注册一个不渲染的 Conversation Definition，只记 childId → 成员名。
		const memberLabels = { map: new Map(), version: 0, listeners: new Set() };
		function rememberMemberLabel(childId, label) {
			if (typeof childId !== "string" || typeof label !== "string" || label === "" || memberLabels.map.get(childId) === label) return;
			memberLabels.map.set(childId, label);
			memberLabels.version += 1;
			for (const listener of memberLabels.listeners) listener();
		}
		function useMemberLabelsVersion() {
			const [version, setVersion] = useState(memberLabels.version);
			useEffect(() => {
				const listener = () => setVersion(memberLabels.version);
				memberLabels.listeners.add(listener);
				listener();
				return () => memberLabels.listeners.delete(listener);
			}, []);
			return version;
		}
		const workflowMemberLabelDefinition = {
			kind: "pod-ui/workflow-member-label",
			match: {
				"tool-workflow/agent-start": (event) => typeof event.data?.childId === "string" ? { id: event.data.childId, role: "start" } : null
			},
			start: (_context, match) => {
				rememberMemberLabel(match.event.data.childId, match.event.data.label);
				return { label: match.event.data.label };
			},
			update: (context) => context.state,
			publication: () => "none"
		};

		// ---- Gemini 外援：读中转写的状态板 ----
		// 外部子任务（mode: "external"）本地没有子会话也没有运行状态；以前靠对话里的完成通知判断结束，
		// 可通知落在上下文压缩之前时页面根本看不到，气泡就一直挂着。现在由 Gemini 中转（~/agy/relay.mjs）
		// 把每个任务的状态写进 ~/work/gemini/_board/board.json，这里按主会话的工作区轮询它。
		const GEMINI_BOARD = "gemini/_board/board.json";
		const GEMINI_STALE_MS = 2 * 60 * 1000;
		const GEMINI_POLL_MS = { busy: 3000, idle: 5000, hidden: 60000 };
		const geminiBoard = { tasks: [], signature: "", version: 0, listeners: new Set(), routerId: null, files: null, timer: null };

		/** 正在跑：中转标了 running，且心跳没断（中转每 30 秒报一次，断了两分钟就当它异常结束）。 */
		function geminiRunning(task, now = Date.now()) {
			return task?.state === "running" && now - (task.heartbeatAt ?? 0) < GEMINI_STALE_MS;
		}

		async function pollGeminiBoard() {
			clearTimeout(geminiBoard.timer);
			const { files, routerId } = geminiBoard;
			if (files != null && routerId != null) {
				try {
					const result = await files.read(routerId, GEMINI_BOARD, {});
					// 还没派过任何 Gemini 任务时状态板不存在
					const tasks = result?.ok === true ? Object.values(JSON.parse(result.value.text).tasks ?? {}) : [];
					const now = Date.now();
					const signature = tasks.map((t) => `${t.cwd}|${t.state}|${t.turns}|${geminiRunning(t, now)}|${t.model}|${t.effort}|${t.label}|${t.doing ?? ""}|${t.activityAt ?? ""}`).join("\n");
					if (signature !== geminiBoard.signature) {
						geminiBoard.tasks = tasks;
						geminiBoard.signature = signature;
						geminiBoard.version += 1;
						for (const listener of geminiBoard.listeners) listener();
					}
				} catch (error) {
					console.error("pod-ui: 读 Gemini 状态板失败", error);
				}
			}
			if (geminiBoard.files == null) return;
			const delay = document.hidden ? GEMINI_POLL_MS.hidden : geminiBoard.tasks.some((t) => geminiRunning(t)) ? GEMINI_POLL_MS.busy : GEMINI_POLL_MS.idle;
			geminiBoard.timer = setTimeout(pollGeminiBoard, delay);
		}

		function startGeminiBoard(files, disposers) {
			geminiBoard.files = files;
			const onVisibility = () => {
				if (!document.hidden) pollGeminiBoard();
			};
			document.addEventListener("visibilitychange", onVisibility);
			pollGeminiBoard();
			const stop = () => {
				document.removeEventListener("visibilitychange", onVisibility);
				clearTimeout(geminiBoard.timer);
				geminiBoard.timer = null;
				if (geminiBoard.files === files) geminiBoard.files = null;
			};
			disposers?.push(stop);
			return stop;
		}

		// ---- 侧栏时间：dsh 的 updatedAt 只认人发的消息，定时任务跑的轮次不算；按最后一轮开始的事件时间补上 ----
		const turnTimes = { byId: new Map(), pending: new Set(), version: 0, listeners: new Set(), session: null };

		function lastTurnSeq(summary) {
			const outline = summary?.projectionValues?.turnOutline;
			const last = Array.isArray(outline) && outline.length > 0 ? outline[outline.length - 1] : null;
			return Number.isFinite(last?.seq) ? last.seq : null;
		}

		/** 读到最后一轮开头那条事件（只要 1 条消息），取其中最晚的时间；同一轮只读一次。 */
		async function loadTurnTime(id, seq) {
			const key = `${id}:${seq}`;
			if (turnTimes.session == null || turnTimes.pending.has(key) || turnTimes.byId.get(id)?.seq === seq) return;
			turnTimes.pending.add(key);
			try {
				const request = { address: { kind: "session", sessionId: id }, throughSeq: seq, maxMessages: 1 };
				const value = unwrap(await turnTimes.session.page(request), "读会话时间");
				let time = Number.NEGATIVE_INFINITY;
				for (const record of value?.records ?? []) {
					const t = record?.event?.time;
					if (Number.isFinite(t) && t > time) time = t;
				}
				if (!Number.isFinite(time)) return;
				turnTimes.byId.set(id, { seq, time });
				turnTimes.version += 1;
				for (const listener of turnTimes.listeners) listener();
			} catch (error) {
				console.warn("pod-ui: 读会话时间失败", error);
			} finally {
				turnTimes.pending.delete(key);
			}
		}

		/** 订阅并按需补读；返回取时间的函数：updatedAt 和最后一轮时间取较晚的。 */
		function useTurnTimes(summaries) {
			const [, setVersion] = useState(turnTimes.version);
			useEffect(() => {
				const listener = () => setVersion(turnTimes.version);
				turnTimes.listeners.add(listener);
				return () => turnTimes.listeners.delete(listener);
			}, []);
			const wanted = summaries.filter((summary) => summary != null).map((summary) => [summary.id, lastTurnSeq(summary)]).filter(([, seq]) => seq !== null);
			const signature = wanted.map(([id, seq]) => `${id}:${seq}`).join("|");
			useEffect(() => {
				for (const [id, seq] of wanted) void loadTurnTime(id, seq);
			}, [signature]);
			return (summary) => {
				const base = toTime(summary?.updatedAt);
				const turn = summary == null ? undefined : turnTimes.byId.get(summary.id)?.time;
				if (!Number.isFinite(turn)) return base;
				return Number.isFinite(base) && base > turn ? base : turn;
			};
		}

		/** 订阅状态板；传 routerId 的组件顺便告诉轮询该用哪个会话的工作区去读。 */
		function useGeminiTasks(routerId) {
			const [, setVersion] = useState(geminiBoard.version);
			useEffect(() => {
				const listener = () => setVersion(geminiBoard.version);
				geminiBoard.listeners.add(listener);
				listener();
				return () => geminiBoard.listeners.delete(listener);
			}, []);
			useEffect(() => {
				if (routerId == null || routerId === geminiBoard.routerId) return;
				geminiBoard.routerId = routerId;
				pollGeminiBoard();
			}, [routerId]);
			return geminiBoard.tasks;
		}

		/** 任务归属：主会话的任务目录在 ~/work/gemini，模块的在 ~/work/modules/<模块>/gemini。 */
		function geminiOwnerOf(sessionId, byId) {
			if (sessionId == null || byId?.[sessionId] == null) return null;
			if (sessionId === pickRouterId(byId)) return "main";
			return moduleSlugOf(byId[sessionId].cwd, MAIN_DIR);
		}

		function geminiBusyCount(owner, tasks) {
			if (owner == null) return 0;
			const now = Date.now();
			return tasks.filter((t) => t.owner === owner && geminiRunning(t, now)).length;
		}

		// ---- Muse 外援：读 Surf 写的状态板 ----
		/** Surf 模块的目录（可配置），Muse 状态板跟着它走。 */
		function surfDir() {
			return MODULE_CATALOG.find((entry) => entry.name === "Surf")?.dir ?? `${MAIN_DIR}/modules/surf`;
		}

		/** 状态板路径相对主会话工作区（MAIN_DIR）；Surf 不在其下时用绝对路径。 */
		function museBoardPath() {
			const dir = surfDir();
			return dir.startsWith(`${MAIN_DIR}/`) ? `${dir.slice(MAIN_DIR.length + 1)}/muse/board.json` : `${dir}/muse/board.json`;
		}
		const MUSE_POLL_MS = { busy: 5000, idle: 15000, hidden: 60000 };
		const museBoard = { tasks: [], signature: "", version: 0, listeners: new Set(), routerId: null, files: null, timer: null };

		function museRunning(task) {
			return task?.status === "running" || task?.status === "awaiting-approval";
		}

		function museFailed(task) {
			return task?.status === "failed" || task?.status === "interrupted" || task?.status === "login-lost";
		}

		function parseMuseTime(str) {
			if (typeof str !== "string") return Number.NaN;
			const m = str.trim().match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);
			return m ? Date.parse(`${m[1]}T${m[2]}:00+08:00`) : Number.NaN;
		}

		async function pollMuseBoard() {
			clearTimeout(museBoard.timer);
			const { files, routerId } = museBoard;
			if (files != null && routerId != null) {
				try {
					const result = await files.read(routerId, museBoardPath(), {});
					const parsed = result?.ok === true ? JSON.parse(result.value.text) : [];
					const tasks = Array.isArray(parsed) ? parsed : [];
					const signature = tasks.map((t) => `${t.id}|${t.status}|${t.started}|${t.updated}|${t.interrupts}|${t.note ?? ""}`).join("\n");
					if (signature !== museBoard.signature) {
						museBoard.tasks = tasks;
						museBoard.signature = signature;
						museBoard.version += 1;
						for (const listener of museBoard.listeners) listener();
					}
				} catch (error) {
					console.error("pod-ui: 读 Muse 状态板失败", error);
				}
			}
			if (museBoard.files == null) return;
			const delay = document.hidden ? MUSE_POLL_MS.hidden : museBoard.tasks.some(museRunning) ? MUSE_POLL_MS.busy : MUSE_POLL_MS.idle;
			museBoard.timer = setTimeout(pollMuseBoard, delay);
		}

		function startMuseBoard(files, disposers) {
			museBoard.files = files;
			const onVisibility = () => {
				if (!document.hidden) pollMuseBoard();
			};
			document.addEventListener("visibilitychange", onVisibility);
			pollMuseBoard();
			const stop = () => {
				document.removeEventListener("visibilitychange", onVisibility);
				clearTimeout(museBoard.timer);
				museBoard.timer = null;
				if (museBoard.files === files) museBoard.files = null;
			};
			disposers?.push(stop);
			return stop;
		}

		function useMuseTasks(routerId) {
			const [, setVersion] = useState(museBoard.version);
			useEffect(() => {
				const listener = () => setVersion(museBoard.version);
				museBoard.listeners.add(listener);
				listener();
				return () => museBoard.listeners.delete(listener);
			}, []);
			useEffect(() => {
				if (routerId == null || routerId === museBoard.routerId) return;
				museBoard.routerId = routerId;
				pollMuseBoard();
			}, [routerId]);
			return museBoard.tasks;
		}

		/** Muse 气泡仅在 Surf 模块会话中显示（Muse 属于 Surf 的云端外援，不冒进主会话 Pod）。 */
		function museVisible(sessionId, byId) {
			if (sessionId == null || byId?.[sessionId] == null) return false;
			const dir = surfDir();
			const cwd = byId[sessionId].cwd ?? "";
			return cwd === dir || cwd.startsWith(`${dir}/`);
		}

		function museBusyCount(visible, tasks) {
			return visible ? tasks.filter(museRunning).length : 0;
		}

		// ---- 模块「一句话当前状态」：读模块自己写的 status.txt ----
		// 格式 `<run|done>|<文字>|<CST 时间 YYYY-MM-DD HH:MM>`，一行、覆盖写。内容是外部数据：只当纯文本显示（React 子节点，不解析），
		// 去掉控制字符、限长。判断规则见 ui-prototype/status-feature.md 第 3 节：run 只在会话正在跑且不早于这一轮时才显示，done 只在 3 天内显示。
		const STATUS_FILE = "status.txt";
		const STATUS_POLL_MS = { busy: 15000, idle: 60000 };
		const STATUS_MAX_BYTES = 200;
		const STATUS_MAX_CHARS = 16;
		const STATUS_DONE_TTL_MS = 3 * 24 * 3600 * 1000;
		const STATUS_SLACK_MS = 60 * 1000; // 文件里的时间只到分钟，和会话更新时间比较时留一分钟余量
		const moduleStatus = { map: new Map(), version: 0, listeners: new Set(), files: null, targets: [], busy: false, timer: null };

		/** 解析一行状态；格式不对、太长、时间不合法一律当没有。 */
		function parseStatus(text) {
			if (typeof text !== "string" || new TextEncoder().encode(text).length > STATUS_MAX_BYTES) return null;
			const parts = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n")[0].split("|").map((part) => part.trim());
			if (parts.length < 3) return null;
			const kind = parts[0];
			const body = parts.slice(1, -1).join("|").trim();
			const stamp = parts[parts.length - 1].match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);
			if ((kind !== "run" && kind !== "done") || body === "" || stamp === null) return null;
			const at = Date.parse(`${stamp[1]}T${stamp[2]}:00+08:00`);
			if (!Number.isFinite(at)) return null;
			const chars = Array.from(body);
			return { kind, at, text: chars.length > STATUS_MAX_CHARS ? `${chars.slice(0, STATUS_MAX_CHARS - 1).join("")}…` : body };
		}

		async function pollModuleStatus() {
			clearTimeout(moduleStatus.timer);
			const { files, targets } = moduleStatus;
			if (files != null && !document.hidden) {
				let changed = false;
				await Promise.all(targets.map(async (id) => {
					try {
						const result = await files.read(id, STATUS_FILE, {});
						// 没写过状态文件的模块读不到：当没有
						const next = result?.ok === true ? parseStatus(result.value?.text) : null;
						if (JSON.stringify(moduleStatus.map.get(id) ?? null) === JSON.stringify(next)) return;
						if (next === null) moduleStatus.map.delete(id);
						else moduleStatus.map.set(id, next);
						changed = true;
					} catch (error) {
						console.error("pod-ui: 读模块状态失败", error);
					}
				}));
				if (changed) {
					moduleStatus.version += 1;
					for (const listener of moduleStatus.listeners) listener();
				}
			}
			if (moduleStatus.files == null) return;
			moduleStatus.timer = setTimeout(pollModuleStatus, moduleStatus.busy ? STATUS_POLL_MS.busy : STATUS_POLL_MS.idle);
		}

		function startModuleStatus(files) {
			moduleStatus.files = files;
			const onVisibility = () => {
				if (!document.hidden) pollModuleStatus();
			};
			document.addEventListener("visibilitychange", onVisibility);
			return () => {
				document.removeEventListener("visibilitychange", onVisibility);
				clearTimeout(moduleStatus.timer);
				moduleStatus.timer = null;
				if (moduleStatus.files === files) moduleStatus.files = null;
			};
		}

		/** 订阅各模块的状态；侧栏的 ModuleList 传 targets（模块会话）并负责轮询，会话头部不传、只订阅。 */
		function useModuleStatus(targets) {
			const [, setVersion] = useState(moduleStatus.version);
			useEffect(() => {
				const listener = () => setVersion(moduleStatus.version);
				moduleStatus.listeners.add(listener);
				return () => moduleStatus.listeners.delete(listener);
			}, []);
			// 签名里带上更新时间和运行标志：模块一开始跑、一跑完（run → done）都会立刻重读一次
			const signature = targets === undefined ? null : targets.map((t) => `${t.id}:${t.updatedAt}:${t.running}`).join(",");
			useEffect(() => {
				if (targets === undefined) return;
				moduleStatus.targets = targets.map((t) => t.id);
				moduleStatus.busy = targets.some((t) => t.running);
				pollModuleStatus();
			}, [signature]);
			return moduleStatus.map;
		}

		function helperText(workers, gemini, muse = 0) {
			return [workers > 0 ? `${workers} 个 Worker` : null, gemini > 0 ? `${gemini} 个 Gemini` : null, muse > 0 ? `${muse} 个 Muse` : null].filter(Boolean).join(" · ");
		}

		/** 侧栏行和会话头部共用的一句话：在跑 → 模块写的进度，没写就是「运行中 · N 个 Worker · N 个 Gemini」；没在跑 → 3 天内的结果摘要，否则 fallback。 */
		function oneLineStatus(summary, running, helpers, fallback) {
			const file = summary == null ? null : moduleStatus.map.get(summary.id) ?? null;
			if (running) {
				if (file?.kind === "run" && file.at + STATUS_SLACK_MS >= toTime(summary.updatedAt)) return file.text;
				return helpers !== "" ? `运行中 · ${helpers}` : "运行中";
			}
			if (file?.kind === "done" && Date.now() - file.at < STATUS_DONE_TTL_MS) return file.text;
			return fallback;
		}

		const EFFORT_NAMES = { low: "低", medium: "中", high: "高" };
		/** 模型 id → 气泡上的短名（去掉厂商前缀，留型号和版本）。 */
		function modelName(id) {
			const model = String(id ?? "").toLowerCase();
			if (/argon/.test(model)) return "Argon 4";
			if (/gemini-[\d.]+-flash/.test(model)) return `Flash ${model.match(/gemini-([\d.]+)-flash/)[1]}`;
			const claude = model.match(/claude-(opus|sonnet|haiku)-(\d+)-(\d+)/);
			if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}`;
			return model.replace(/^[a-z]+:/, "");
		}

		function labelOf(entry, summary) {
			return entry.label || entry.description || entry.title || summary?.title || "Worker";
		}

		function isRunning(entry, byId, statuses) {
			// Gemini 等外部任务改由状态板出气泡（见 useBubbles 的 gemini 参数）
			if (entry.mode === "external") return false;
			const status = statuses !== void 0 && statuses !== null && typeof statuses.get === "function" ? statuses.get(entry.id) : void 0;
			return (status?.running ?? byId?.[entry.id]?.running) === true;
		}

		/** 从 subagentCatalog 匹配对应的 Gemini external 子会话 ID，供气泡停止按钮调用 interruptByParent。 */
		function findGeminiChildId(task, catalog) {
			if (!Array.isArray(catalog)) return null;
			const externals = catalog.filter((entry) => entry?.mode === "external" && typeof entry.id === "string" && entry.id !== "");
			if (externals.length === 0) return null;
			const started = task?.runStartedAt;
			if (Number.isFinite(started)) {
				let best = null;
				let bestDiff = 60000;
				for (const entry of externals) {
					const t = toTime(entry.createdAt);
					const diff = Number.isFinite(t) ? Math.abs(t - started) : Number.POSITIVE_INFINITY;
					if (diff < bestDiff) {
						best = entry;
						bestDiff = diff;
					}
				}
				if (best !== null) return best.id;
			}
			const byLabel = externals.find((entry) => entry.label && (entry.label === task?.label || entry.label === task?.task));
			if (byLabel) return byLabel.id;
			return externals.length === 1 ? externals[0].id : null;
		}

		/** Bubble lifecycle: run → done (green, held briefly) → pop → removed. gemini / muse：外部外援状态板。 */
		function useBubbles(catalog, byId, statuses, gemini, muse = []) {
			const [items, setItems] = useState([]);
			const seq = useRef(0);
			const timers = useRef(new Map());
			useEffect(() => {
				const running = new Map();
				for (const entry of Array.isArray(catalog) ? catalog : []) if (entry?.id && isRunning(entry, byId, statuses)) running.set(entry.id, entry);
				// 同一个 Gemini 任务每续派一轮出一个新气泡（id 带轮次），这一轮结束就飞回去
				for (const task of gemini) if (geminiRunning(task)) running.set(`gem:${task.cwd}:${task.turns}`, { gemini: task });
				for (const task of muse) if (museRunning(task)) running.set(`muse:${task.id}`, { muse: task });
				setItems((prev) => {
					let changed = false;
					const next = prev.map((item) => {
						if (item.phase !== "run") return item;
						if (running.has(item.id)) {
							if (item.kind === "gemini" && !item.childId) {
								const childId = findGeminiChildId(running.get(item.id).gemini, catalog);
								if (childId) {
									changed = true;
									return { ...item, childId };
								}
							}
							return item;
						}
						changed = true;
						if (item.kind === "muse") {
							const final = muse.find((t) => t.id === item.taskId) ?? null;
							return { ...item, phase: "done", failed: final != null && museFailed(final) };
						}
						const final = item.external ? gemini.find((t) => t.cwd === item.cwd) : null;
						return { ...item, phase: "done", failed: final?.state === "error" || (final != null && !geminiRunning(final) && final.state === "running") };
					});
					for (const [id, entry] of running) {
						if (next.some((item) => item.id === id)) continue;
						changed = true;
						if (entry.gemini) {
							const task = entry.gemini;
							next.push({ id, childId: findGeminiChildId(task, catalog), external: true, kind: "gemini", cwd: task.cwd, task: task.task, label: task.label || task.task, turns: task.turns ?? 1, model: modelName(task.model), effort: EFFORT_NAMES[task.effort] ?? null, claude: /claude/.test(String(task.model ?? "")), start: task.runStartedAt ?? Date.now(), phase: "run" });
							continue;
						}
						if (entry.muse) {
							const task = entry.muse;
							const started = parseMuseTime(task.started);
							next.push({ id, external: true, kind: "muse", taskId: task.id, thread: task.thread ?? "", label: task.title || task.id, model: "Muse", effort: task.status === "awaiting-approval" ? "等审批" : null, start: Number.isFinite(started) ? started : Date.now(), phase: "run" });
							continue;
						}
						const started = toTime(byId?.[id]?.createdAt);
						seq.current += 1;
						// Worker 气泡只写任务名（不写模型）
						next.push({ id, seq: seq.current, mode: entry.mode, label: labelOf(entry, byId?.[id]), start: Number.isFinite(started) ? started : Date.now(), phase: "run" });
					}
					return changed ? next : prev;
				});
			}, [catalog, byId, statuses, gemini, muse]);
			useEffect(() => {
				for (const item of items) {
					const key = `${item.id}:${item.phase}`;
					if (timers.current.has(key)) continue;
					if (item.phase === "done") timers.current.set(key, setTimeout(() => setItems((prev) => prev.map((x) => x.id === item.id ? { ...x, phase: "pop" } : x)), DONE_HOLD_MS));
					if (item.phase === "pop") timers.current.set(key, setTimeout(() => setItems((prev) => prev.filter((x) => x.id !== item.id)), POP_MS));
				}
			}, [items]);
			useEffect(() => () => {
				for (const timer of timers.current.values()) clearTimeout(timer);
			}, []);
			return items;
		}

		/** on 变假后再保留 ms 毫秒（让淡出动画播完）才返回假。 */
		function useLinger(on, ms) {
			const [shown, setShown] = useState(on);
			useEffect(() => {
				if (on) {
					setShown(true);
					return void 0;
				}
				const timer = setTimeout(() => setShown(false), ms);
				return () => clearTimeout(timer);
			}, [on, ms]);
			return shown;
		}

		function useNow(active) {
			const [now, setNow] = useState(() => Date.now());
			useEffect(() => {
				if (!active) return void 0;
				const timer = setInterval(() => setNow(Date.now()), 1000);
				return () => clearInterval(timer);
			}, [active]);
			return now;
		}

		function formatElapsed(ms) {
			const sec = Math.max(0, Math.floor(ms / 1000));
			return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
		}

		// ---- 气泡飞行：从吉祥物飞进停靠带，完成后飞回吉祥物 ----
		/** 停靠带会裁切溢出，飞行用一个固定定位的替身完成，真身原地隐藏。 */
		function ghostOf(el) {
			const r = el.getBoundingClientRect();
			const ghost = el.cloneNode(true);
			ghost.classList.add("cc-bubble-ghost");
			ghost.setAttribute("aria-hidden", "true");
			Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, visibility: "", transform: "" });
			ghost.style.setProperty("--bub", getComputedStyle(el).getPropertyValue("--bub"));
			document.body.appendChild(ghost);
			return { ghost, cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
		}

		/** 沿上抛弧线在 home 与原位之间飞行；outbound 为真时从 home 飞到原位并放大，否则飞回 home，缩到五成并淡出。 */
		function flightFrames(dx, dy, motion, outbound, arc) {
			const frames = [];
			const steps = 36;
			for (let i = 0; i <= steps; i++) {
				const p = motion.x(((i / steps) * motion.ms) / 1000);
				const away = outbound ? 1 - p : p;
				const c = Math.min(Math.max(p, 0), 1);
				const lift = -arc * 4 * c * (1 - c);
				const scale = outbound ? 0.25 + 0.75 * p : 1 - 0.5 * p;
				const opacity = outbound ? Math.min(1, p * 4) : Math.max(0, Math.min(1, (1 - p) / 0.4));
				frames.push({ transform: `translate(${dx * away}px, ${dy * away + lift}px) scale(${scale})`, opacity });
			}
			return frames;
		}

		function flyGhost(el, home, motion, outbound, onDone) {
			const { ghost, cx, cy } = ghostOf(el);
			const frames = REDUCED_MOTION || home === null
				? (outbound ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 1 }, { opacity: 0 }])
				: flightFrames(home.x - cx, home.y - cy, motion, outbound, outbound ? 36 : 24);
			const animation = ghost.animate(frames, { duration: frames.length === 2 ? 200 : motion.ms, easing: "linear", fill: "forwards" });
			animation.onfinish = animation.oncancel = () => {
				ghost.remove();
				if (onDone) onDone();
			};
		}

		/** 吉祥物收到交差时轻点一下头（衰减的上下压缩）。 */
		function nod(el) {
			if (el === null || REDUCED_MOTION) return;
			const frames = [];
			for (let i = 0; i <= 30; i++) {
				const t = ((i / 30) * NOD.ms) / 1000;
				const k = 0.05 * Math.exp(-6 * t) * Math.sin((2 * Math.PI * t) / 0.35);
				frames.push({ transform: `scale(${1 + k}, ${1 - k})` });
			}
			el.animate(frames, { duration: NOD.ms, easing: "linear" });
		}

		// 同一条外援通道（Antigravity）里也能跑 Claude Opus / Sonnet：那时换成放射状星芒和陶土色
		const CLAUDE_BURST = h("svg", { viewBox: "0 0 24 24", "aria-hidden": true },
			h("path", { d: "M12 2.5l1.3 6.4 4.9-4.3-3.1 5.8 6.4.3-6 2.3 4.6 4.5-6.1-1.9.6 6.4L12 16.6 9.4 22l.6-6.4-6.1 1.9 4.6-4.5-6-2.3 6.4-.3-3.1-5.8 4.9 4.3z" }));
		// Gemini 官方彩标（svgl）；滤镜和蒙版的 id 加了 ccg- 前缀，免得和页面上别的 SVG 重名
		const GEMINI_LOGO = "<svg viewBox=\"0 0 296 298\" fill=\"none\"><mask id=\"ccg-a\" x=\"0\" y=\"0\" maskUnits=\"userSpaceOnUse\" style=\"mask-type:alpha\"><path fill=\"#3186FF\" d=\"M141.201 4.886c2.282-6.17 11.042-6.071 13.184.148l5.985 17.37a184.004 184.004 0 0 0 111.257 113.049l19.304 6.997c6.143 2.227 6.156 10.91.02 13.155l-19.35 7.082a184.001 184.001 0 0 0-109.495 109.385l-7.573 20.629c-2.241 6.105-10.869 6.121-13.133.025l-7.908-21.296a184 184 0 0 0-109.02-108.658l-19.698-7.239c-6.102-2.243-6.118-10.867-.025-13.132l20.083-7.467A183.998 183.998 0 0 0 133.291 26.28l7.91-21.394Z\"/></mask><g mask=\"url(#ccg-a)\"><g filter=\"url(#ccg-b)\"><ellipse cx=\"163\" cy=\"149\" fill=\"#3689FF\" rx=\"196\" ry=\"159\"/></g><g filter=\"url(#ccg-c)\"><ellipse cx=\"33.5\" cy=\"142.5\" fill=\"#F6C013\" rx=\"68.5\" ry=\"72.5\"/></g><g filter=\"url(#ccg-d)\"><ellipse cx=\"19.5\" cy=\"148.5\" fill=\"#F6C013\" rx=\"68.5\" ry=\"72.5\"/></g><g filter=\"url(#ccg-e)\"><path fill=\"#FA4340\" d=\"M194 10.5C172 82.5 65.5 134.333 22.5 135L144-66l50 76.5Z\"/></g><g filter=\"url(#ccg-f)\"><path fill=\"#FA4340\" d=\"M190.5-12.5C168.5 59.5 62 111.333 19 112L140.5-89l50 76.5Z\"/></g><g filter=\"url(#ccg-g)\"><path fill=\"#14BB69\" d=\"M194.5 279.5C172.5 207.5 66 155.667 23 155l121.5 201 50-76.5Z\"/></g><g filter=\"url(#ccg-h)\"><path fill=\"#14BB69\" d=\"M196.5 320.5C174.5 248.5 68 196.667 25 196l121.5 201 50-76.5Z\"/></g></g><defs><filter id=\"ccg-b\" width=\"464\" height=\"390\" x=\"-69\" y=\"-46\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"18\"/></filter><filter id=\"ccg-c\" width=\"265\" height=\"273\" x=\"-99\" y=\"6\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter><filter id=\"ccg-d\" width=\"265\" height=\"273\" x=\"-113\" y=\"12\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter><filter id=\"ccg-e\" width=\"299.5\" height=\"329\" x=\"-41.5\" y=\"-130\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter><filter id=\"ccg-f\" width=\"299.5\" height=\"329\" x=\"-45\" y=\"-153\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter><filter id=\"ccg-g\" width=\"299.5\" height=\"329\" x=\"-41\" y=\"91\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter><filter id=\"ccg-h\" width=\"299.5\" height=\"329\" x=\"-39\" y=\"132\" color-interpolation-filters=\"sRGB\" filterUnits=\"userSpaceOnUse\"><feFlood flood-opacity=\"0\" result=\"BackgroundImageFix\"/><feBlend in=\"SourceGraphic\" in2=\"BackgroundImageFix\" result=\"shape\"/><feGaussianBlur result=\"effect1_foregroundBlur_69_17998\" stdDeviation=\"32\"/></filter></defs></svg>";
		const WK_RADIUS = [2.4, 1.8, 1.3, 1, 0.8, 0.65];
		const WK_OPACITY = [1, 0.8, 0.6, 0.45, 0.35, 0.3];
		/** Worker 图标：m 颗大小不等的小圆绕同一个圆心转，第 1 个 Worker 3 颗，之后每个多一颗，到 6 颗后循环；转满 L 圈重合一次。 */
		function workerIcon(seq) {
			const m = 3 + ((seq - 1) % 4);
			const half = Math.ceil(m / 2);
			let laps;
			if (m === 3) laps = [2, 1, -1];
			else {
				const queue = [];
				for (let l = half; l >= 1; l--) queue.push(l, -l);
				laps = queue.slice(0, m);
			}
			return h("svg", { viewBox: "4 4 16 16", style: { "--T": `${(1.3 * half).toFixed(1)}s` }, "aria-hidden": true },
				laps.map((n, x) => h("g", { key: x, className: "cc-wsat", style: { "--n": n, "--a": `${Math.round((360 / m) * x)}deg` } },
					h("circle", { cx: 12, cy: 7.4, r: WK_RADIUS[x], opacity: WK_OPACITY[x] }))));
		}

		// 扁平图标：完成打勾、出错感叹号（跑着时 Worker 显示绕圈的小圆，外援显示 Gemini 彩标 / Claude 星芒）
		const DONE_TICK = h("svg", { viewBox: "0 0 24 24", "aria-hidden": true },
			h("path", { d: "M9.5 16.2 5.3 12l-1.6 1.6 5.8 5.8L20.3 8.6 18.7 7z" }));
		const FAIL_MARK = h("svg", { viewBox: "0 0 24 24", "aria-hidden": true },
			h("path", { d: "M10.6 4h2.8l-.4 11h-2zM12 17.2a1.7 1.7 0 1 1 0 3.4 1.7 1.7 0 0 1 0-3.4z" }));
		const STOP_MARK = h("svg", { viewBox: "0 0 16 16", "aria-hidden": true },
			h("rect", { x: 4, y: 4, width: 8, height: 8, rx: 1.8 }));

		/** Muse 图标：四芒星与伴星。 */
		const MUSE_LOGO = h("svg", { viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": true },
			h("path", { d: "M12 2.4c.5 3.8 2.8 6.1 6.6 6.6-3.8.5-6.1 2.8-6.6 6.6-.5-3.8-2.8-6.1-6.6-6.6 3.8-.5 6.1-2.8 6.6-6.6Z" }),
			h("circle", { cx: 18.2, cy: 17.5, r: 2.1, opacity: .75 }),
			h("circle", { cx: 5.5, cy: 16.8, r: 1.3, opacity: .55 }));

		/** 气泡文字：外援是「任务名 · 模型 · 思考强度」，Worker 只有任务名。 */
		const GEMINI_QUIET_MIN = 2;
		/** 外援气泡的进度：跑了几分钟、最近一步在做什么；两分钟以上没动静就照实说。 */
		function geminiProgress(item, live, now) {
			if (item.phase !== "run") return null;
			const mins = Math.floor((now - item.start) / 60000);
			const parts = [mins < 1 ? "刚开始" : `${mins} 分钟`];
			const quiet = live?.activityAt ? Math.floor((now - live.activityAt) / 60000) : 0;
			if (quiet >= GEMINI_QUIET_MIN) parts.push(`${quiet} 分钟没动静`);
			else if (live?.doing) parts.push(live.doing);
			return parts.join(" · ");
		}

		/** Muse 气泡的进度：跑了几分钟，等审批时标出「等审批」。 */
		function museProgress(item, live, now) {
			if (item.phase !== "run") return null;
			const mins = Math.floor((now - item.start) / 60000);
			const parts = [mins < 1 ? "刚开始" : `${mins} 分钟`];
			if (live?.status === "awaiting-approval") parts.push("等审批");
			return parts.join(" · ");
		}

		function bubbleText(label, item, progress = null) {
			return h("span", { className: "cc-b-text" }, label,
				progress === null ? null : h("span", { className: "cc-b-prog" }, ` · ${progress}`),
				[item.model, item.effort].filter(Boolean).map((part) => h(Fragment, { key: part }, h("span", { className: "cc-b-meta" }, ` · ${part}`))));
		}

		function Bubble({ sessionId, item, live, now, home, openWorker, stopWorker, onHome, registerEl }) {
			const ref = useRef(null);
			const homeRef = useRef(home);
			homeRef.current = home;
			const [stopping, setStopping] = useState(false);
			useLayoutEffect(() => {
				const el = ref.current;
				registerEl(item.id, el);
				el.style.visibility = "hidden";
				// 挂载时停靠带可能还在旧位置（卡片随后才让出停靠带），等两帧布局稳定再起飞
				let frame = requestAnimationFrame(() => {
					frame = requestAnimationFrame(() => {
						if (!el.isConnected || el.classList.contains("cc-pop")) return;
						flyGhost(el, homeRef.current, FLY_OUT, true, () => {
							if (el.isConnected && !el.classList.contains("cc-pop")) el.style.visibility = "";
						});
					});
				});
				return () => {
					cancelAnimationFrame(frame);
					registerEl(item.id, null);
				};
			}, []);
			useLayoutEffect(() => {
				const el = ref.current;
				if (item.phase !== "pop" || el.style.visibility === "hidden") return;
				flyGhost(el, homeRef.current, FLY_HOME, false, onHome);
				el.style.visibility = "hidden";
			}, [item.phase]);
			// 用时和轮次不占气泡文字，放进悬停提示
			const state = item.phase === "run" ? `已运行 ${formatElapsed(now - item.start)}` : item.failed ? "出错" : "完成";
			const doneIcon = item.phase === "run" ? null : item.failed ? FAIL_MARK : DONE_TICK;
			const canStop = item.phase === "run" && typeof stopWorker === "function" && (!item.external || (item.kind === "gemini" && Boolean(item.childId)));
			const handleStop = (event) => {
				event.stopPropagation();
				if (stopping) return;
				setStopping(true);
				Promise.resolve(stopWorker(sessionId, item)).catch((error) => {
					console.error("pod-ui: 停止任务失败", error);
					setStopping(false);
				});
			};
			const stopBtn = canStop ? h("button", {
				type: "button",
				className: "cc-b-stop",
				disabled: stopping,
				"aria-label": `停止 ${item.label}`,
				title: stopping ? "正在停止…" : "停止任务",
				onClick: handleStop,
				onKeyDown: (event) => event.stopPropagation()
			}, STOP_MARK) : null;
			// Muse 云端外援
			if (item.kind === "muse") {
				const approval = live?.status === "awaiting-approval" ? " cc-approval" : "";
				return h("button", {
					ref,
					type: "button",
					className: `cc-bubble cc-muse cc-${item.phase}${item.failed ? " cc-failed" : ""}${approval}`,
					title: `Muse 外援 · ${item.label} · ${state}（在 muse.ai 云端运行，结果会由 Surf 取回）`,
					"aria-disabled": true
				},
				doneIcon !== null
					? h("span", { className: "cc-b-idx cc-b-tick" }, doneIcon)
					: h("span", { className: "cc-b-muse" }, MUSE_LOGO),
				bubbleText(item.label, item, museProgress(item, live, now)));
			}
			// 外援（Antigravity 里的 Gemini / Claude）：没有可打开的执行记录
			if (item.external) {
				const round = item.turns > 1 ? ` · 第 ${item.turns} 轮` : "";
				return h("div", {
					ref,
					className: `cc-bubble cc-gemini${item.claude ? " cc-claude" : ""} cc-${item.phase}${item.failed ? " cc-failed" : ""}`,
					title: `外援 · 任务目录 ${item.task}${round} · ${state}（在外部运行，没有可打开的执行记录；结果会回到对话里）`,
					"aria-disabled": true
				},
				doneIcon !== null
					? h("span", { className: "cc-b-idx cc-b-tick" }, doneIcon)
					: item.claude
						? h("span", { className: "cc-b-idx" }, CLAUDE_BURST)
						: h("span", { className: "cc-b-gem", dangerouslySetInnerHTML: { __html: GEMINI_LOGO } }),
				bubbleText(item.label, item, geminiProgress(item, live, now)),
				stopBtn);
			}
			return h("div", {
				ref,
				role: "button",
				tabIndex: 0,
				className: `cc-bubble cc-${item.phase}`,
				title: `Worker ${item.seq} · ${state} · 点开看执行记录（只读）`,
				onClick: () => openWorker(sessionId, item),
				onKeyDown: (event) => {
					if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
						event.preventDefault();
						openWorker(sessionId, item);
					}
				}
			},
			h("span", { className: "cc-b-idx cc-b-wk" }, doneIcon ?? workerIcon(item.seq)),
			bubbleText(memberLabels.map.get(item.id) ?? item.label, item),
			stopBtn);
		}

		/** 有气泡离开时，其余气泡从旧位置弹簧补位（FLIP）。 */
		function useShiftAnimation(els) {
			const positions = useRef(new Map());
			useLayoutEffect(() => {
				const seen = new Set();
				for (const [id, el] of els.current) {
					seen.add(id);
					const left = el.offsetLeft;
					const prev = positions.current.get(id);
					positions.current.set(id, left);
					if (prev === void 0 || prev === left || REDUCED_MOTION) continue;
					const frames = [];
					for (let i = 0; i <= 24; i++) frames.push({ transform: `translateX(${(prev - left) * (1 - SHIFT.x(((i / 24) * SHIFT.ms) / 1000))}px)` });
					el.animate(frames, { duration: SHIFT.ms, easing: "linear" });
				}
				for (const id of positions.current.keys()) if (!seen.has(id)) positions.current.delete(id);
			});
		}

		/** 刷新页面后 dsh 默认落在空白新会话；首次加载时切回主会话（只做一次）。 */
		// 手机上页面加载、会话列表到达都可能慢过固定时限；改为「用户还没动过页面」就照样切回
		function useAutoReturn(sessionId, byId, openRouter) {
			useEffect(() => {
				if (autoReturnDone) return;
				if (userActed) {
					finishAutoReturn();
					return;
				}
				if (sessionId === void 0 || byId == null || Object.keys(byId).length === 0 || !archivedReady) return;
				const current = byId[sessionId];
				const routerId = current != null && current.blank !== true ? null : pickRouterId(byId);
				if (routerId !== null && routerId !== sessionId) {
					openRouter(routerId);
					// 等主会话的对话流画出来再撤开屏，免得中间又露出空白页
					setTimeout(finishAutoReturn, BOOT_SETTLE_MS);
				} else finishAutoReturn();
			}, [sessionId, byId, openRouter, archivedReady]);
		}

		/** 当前会话是哪个内置模块（新开还没发消息的空白会话按等认领的模块算），不是就 null。 */
		function guideModuleOf(sessionId, byId) {
			const summary = sessionId == null ? null : byId?.[sessionId];
			if (summary == null || summary.blank === true) return pendingBind?.kind === "module" ? pendingBind.name : pendingBind?.kind === "main" ? MAIN_TITLE : null;
			if (summary.origin === "subagent" || !pinnedSessions.has(sessionId)) return null;
			const name = moduleNameOf(summary);
			return MODULE_CATALOG.some((entry) => entry.name === name) ? name : null;
		}

		/** 宿主 uiSession 注入的当前会话输入操作句柄（按 composer card 登记，供同页 HeroMark 引导复用）。 */
		const composerInputActions = new WeakMap();
		/** 把引导话术写入这张卡片的输入框（优先走宿主 Lexical inputActions，再兜底原生输入事件），由你决定发不发。 */
		const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve()));
		// 等浏览器把选区变化通知给 Lexical（selectionchange 是异步任务，一帧不一定够），最多等 150ms
		const selectionSettled = (change) => new Promise((resolve) => {
			const done = () => {
				document.removeEventListener("selectionchange", done);
				clearTimeout(timer);
				setTimeout(resolve, 0);
			};
			const timer = setTimeout(done, 150);
			document.addEventListener("selectionchange", done);
			change();
		});
		async function fillComposer(card, text, directInputActions) {
			const input = card?.querySelector("[data-composer-input]") ?? null;
			const actions = directInputActions ?? (card != null ? composerInputActions.get(card) : null) ?? null;
			if (actions != null && typeof actions.setDraft === "function") {
				const existing = (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement
					? input.value
					: input?.textContent ?? "").trim();
				if (existing === "") {
					actions.setDraft(text);
				} else {
					let appended = false;
					if (typeof actions.captureInsertion === "function" && typeof actions.insertText === "function") {
						try {
							const span = actions.captureInsertion();
							appended = actions.insertText(`\n\n${text}`, span) === true;
						} catch {
							appended = false;
						}
					}
					if (!appended) actions.setDraft(`${existing}\n\n${text}`);
				}
				if (typeof actions.persistDraft === "function") {
					try { actions.persistDraft(); } catch { /* ignore */ }
				}
				await nextFrame();
				input?.focus();
				if (input == null) return true;
				const current = input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement ? input.value : input.textContent ?? "";
				return current.includes(text.slice(0, 12));
			}
			if (input == null) return false;
			input.focus();
			if (input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement) {
				// 走浏览器原生插入，输入框自己的草稿状态才会跟着更新（只改 value 会被受控组件还原）
				const full = input.value.trim() === "" ? text : `${input.value}\n\n${text}`;
				input.select();
				if (!document.execCommand("insertText", false, full)) {
					Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, full);
					input.dispatchEvent(new Event("input", { bubbles: true }));
				}
			} else {
				// 兜底：无 inputActions 时走 Lexical 支持的 paste / execCommand，绝不直接改 textContent 造成点击即被 EditorState 刷空
				const hasDraft = (input.textContent ?? "").trim() !== "";
				await selectionSettled(() => {});
				await selectionSettled(() => {
					const selection = window.getSelection();
					selection?.selectAllChildren(input);
					if (hasDraft) selection?.collapseToEnd();
				});
				const insert = hasDraft ? ` ${text}` : text;
				const data = new DataTransfer();
				data.setData("text/plain", insert);
				const pasted = !input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
				if (!pasted) document.execCommand("insertText", false, insert);
				await nextFrame();
				return (input.textContent ?? "").includes(text.slice(0, 12));
			}
			return true;
		}

		// 「以后再说」只在这次打开页面期间收起，下次进来还会出现
		const guideSnoozed = new Set();
		// 站点存储被浏览器禁用时读 window.localStorage 本身就会抛错
		const guideStorage = () => {
			try {
				return window.localStorage;
			} catch {
				return null;
			}
		};
		const ONBOARDING_RESET_EPOCH_KEY = "pod-ui:onboarded-reset-epoch";
		function applyOnboardingResetEpoch(epoch) {
			if (typeof epoch !== "string" || epoch === "") return;
			const storage = guideStorage();
			if (storage == null) return;
			try {
				if (storage.getItem(ONBOARDING_RESET_EPOCH_KEY) === epoch) return;
				const removeKeys = [];
				for (let i = 0; i < storage.length; i += 1) {
					const k = storage.key(i);
					if (typeof k === "string" && k.startsWith(ONBOARDING_KEY_PREFIX)) removeKeys.push(k);
				}
				for (const k of removeKeys) storage.removeItem(k);
				storage.setItem(ONBOARDING_RESET_EPOCH_KEY, epoch);
				guideSnoozed.clear();
				notifyPending();
			} catch {
				// 隐私模式忽略
			}
		}
		const setupStatusStore = { value: null, settled: false, listeners: new Set() };
		function emitSetupStatus() {
			const snap = { value: setupStatusStore.value, settled: setupStatusStore.settled };
			for (const fn of setupStatusStore.listeners) fn(snap);
		}
		async function loadSetupStatus() {
			const fallbackTimer = setTimeout(() => {
				if (!setupStatusStore.settled) {
					setupStatusStore.settled = true;
					emitSetupStatus();
				}
			}, 800);
			try {
				const res = await fetch(POD_SETUP_STATUS_ROUTE, { credentials: "same-origin", headers: { Accept: "application/json" } });
				if (!res.ok) return null;
				const data = await res.json();
				setupStatusStore.value = data && typeof data === "object" ? data : null;
				applyOnboardingResetEpoch(setupStatusStore.value?.onboardingResetEpoch);
				return setupStatusStore.value;
			} catch {
				return null;
			} finally {
				clearTimeout(fallbackTimer);
				setupStatusStore.settled = true;
				emitSetupStatus();
			}
		}
		function useSetupStatusState() {
			const [snap, setSnap] = useState(() => ({ value: setupStatusStore.value, settled: setupStatusStore.settled }));
			useEffect(() => {
				setupStatusStore.listeners.add(setSnap);
				setSnap({ value: setupStatusStore.value, settled: setupStatusStore.settled });
				return () => { setupStatusStore.listeners.delete(setSnap); };
			}, []);
			return snap;
		}
		function GuideCheckIcon({ ready }) {
			return h("svg", { viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
				ready
					? h(Fragment, null,
						h("circle", { cx: 8, cy: 8, r: 6.5, fill: "currentColor", fillOpacity: 0.14, stroke: "currentColor", strokeWidth: 1.4 }),
						h("path", { d: "M5.2 8.2l1.9 1.9 3.7-3.9", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" }))
					: h(Fragment, null,
						h("circle", { cx: 8, cy: 8, r: 6.5, fill: "currentColor", fillOpacity: 0.12, stroke: "currentColor", strokeWidth: 1.4 }),
						h("path", { d: "M8 4.9v3.6", stroke: "currentColor", strokeWidth: 1.6, strokeLinecap: "round" }),
						h("circle", { cx: 8, cy: 11.1, r: 0.85, fill: "currentColor" })));
		}
		function GuideSparkIcon() {
			return h("svg", { viewBox: "0 0 16 16", fill: "none", "aria-hidden": true },
				h("path", {
					d: "M8 1.8l1.45 3.65L13.1 6.9 9.45 8.35 8 12l-1.45-3.65L2.9 6.9l3.65-1.45L8 1.8z",
					fill: "currentColor"
				}),
				h("circle", { cx: 12.8, cy: 12.4, r: 1.1, fill: "currentColor", fillOpacity: 0.85 }));
		}
		const guideVisible = (name) => onboardingFor(name) !== null && !guideSnoozed.has(name) && !onboardingDone(guideStorage(), name);
		function GuideCard({ name, rect, onFill, inputActions }) {
			const [, bump] = useState(0);
			const filling = useRef(false);
			const { value: setupStatus } = useSetupStatusState();
			const guide = onboardingFor(name);
			if (!guideVisible(name)) return null;
			const checks = setupChecklistFor(name, setupStatus);
			const snooze = () => {
				guideSnoozed.add(name);
				bump((n) => n + 1);
				notifyPending();
			};
			const finish = () => {
				markOnboardingDone(guideStorage(), name);
				snooze();
			};
			const isMain = name === MAIN_TITLE;
			const accent = isMain ? null : MODULE_LOOKS[name]?.color ?? null;
			const maxWidth = window.innerWidth <= 560 ? Math.max(260, window.innerWidth - 20) : 520;
			const width = Math.round(Math.min(rect.width, maxWidth));
			const left = Math.round(rect.left + Math.max(0, (rect.width - width) / 2));
			const rawRoom = Math.round(rect.top - 14);
			const compact = rawRoom < 450 || window.innerWidth <= 560 || window.innerHeight <= 720;
			const gapToCard = compact ? 8 : 14;
			const bottom = Math.round(window.innerHeight - rect.top + gapToCard);
			const room = Math.max(Math.round(rect.top - gapToCard - 8), 160);
			const mascotPx = room < 320 ? 58 : room < 400 ? 72 : room < 460 ? 86 : 108;
			const showMascot = room >= mascotPx + 195;
			const style = accent === null
				? { left, bottom, width, maxHeight: room }
				: { left, bottom, width, maxHeight: room, "--cc-guide-accent": accent };
			return h("section", { className: "cc-guide", "data-compact": compact ? "1" : undefined, role: "dialog", "aria-label": `${name} 新手引导`, style },
				showMascot && h("img", { className: "cc-guide-mascot", src: ASSETS[guide.portrait], alt: "星铃", height: mascotPx, draggable: false }),
				h("div", { className: "cc-guide-body" },
					h("div", { className: "cc-guide-scroll" },
						h("div", { className: "cc-guide-head" },
							h(SessionAvatar, { id: name, isRouter: isMain, running: false }),
							h("div", { className: "cc-guide-intro" },
								h("div", { className: "cc-guide-kicker" },
									h("span", { className: "cc-guide-kicker-dot", "aria-hidden": true }),
									`${name} · ${isMain ? "新手引导" : "模块引导"}`),
								h("h3", { className: "cc-guide-title" }, guide.title))),
						h("p", { className: "cc-guide-say" }, guide.say),
						checks.length > 0 && h("div", { className: "cc-guide-checks", "aria-label": "环境与前置插件检查" },
							checks.map((item) => h("div", { key: item.id, className: "cc-guide-check", "data-ready": item.ready || undefined },
								h("span", { className: "cc-guide-check-main" },
									h("span", { className: "cc-guide-check-icon" }, h(GuideCheckIcon, { ready: item.ready })),
									h("span", { className: "cc-guide-check-name" }, item.label)),
								h("span", { className: "cc-guide-check-hint" }, item.hint)))),
						h("ol", { className: "cc-guide-steps" }, guide.steps.map((step, index) => h("li", { key: index, className: "cc-guide-step" },
							h("span", { className: "cc-guide-step-num", "aria-hidden": true }, index + 1),
							h("span", { className: "cc-guide-step-text" }, step))))),
					h("div", { className: "cc-guide-actions" },
						h("button", { type: "button", className: "cc-guide-later", onClick: snooze }, "以后再说"),
						h("div", { className: "cc-guide-actions-main" },
							h("button", { type: "button", className: "cc-guide-done", onClick: finish }, "已完成"),
							h("button", { type: "button", className: "cc-guide-go", onClick: () => {
								if (filling.current) return;
								filling.current = true;
								Promise.resolve()
									.then(() => (typeof onFill === "function" ? onFill(guide.prompt) : fillComposer(rect.card, guide.prompt, inputActions)))
									.then((filled) => {
										filling.current = false;
										if (filled) snooze();
									})
									.catch(() => { filling.current = false; });
							} }, h(GuideSparkIcon), "带我设置")))));
		}

		function DockOverlay({ sessionId, useSessions, useSessionStatus, inputActions, openWorker, stopWorker, refreshCatalog, openRouter }) {
			const anchorRef = useRef(null);
			useAttachmentKeeper(sessionId, anchorRef);
			usePendingTick();
			const booting = useBooting();
			const { settled: setupSettled } = useSetupStatusState();
			const hasSessions = typeof useSessions === "function";
			const origin = hasSessions ? useSessions((s) => s.byId?.[sessionId]?.origin) : void 0;
			const catalog = hasSessions ? useSessions((s) => s.projectionsBySession?.[sessionId]?.values?.subagentCatalog) : void 0;
			const byId = hasSessions ? useSessions((s) => s.byId) : void 0;
			const statuses = typeof useSessionStatus === "function" ? useSessionStatus((value) => value) : void 0;
			const state = useRouterState(useSessions);
			const routerId = byId == null ? null : pickRouterId(byId);
			const geminiAll = useGeminiTasks(routerId);
			const museAll = useMuseTasks(routerId);
			const owner = geminiOwnerOf(sessionId, byId);
			const showMuse = museVisible(sessionId, byId);
			const sessionTitle = byId == null ? "" : titleOf(byId[sessionId]);
			const gemini = useMemo(() => geminiAll.filter((task) => task.owner === owner), [geminiAll, owner]);
			const muse = useMemo(() => showMuse ? museAll : [], [museAll, showMuse]);
			const items = useBubbles(catalog, byId, statuses, gemini, muse);
			useMemberLabelsVersion();
			const summary = sessionId == null ? null : byId?.[sessionId];
			const guideName = guideModuleOf(sessionId, byId);
			// 空白欢迎页由 HeroMark 独占引导卡；只有非空白会话或无 HeroMark 时由 DockOverlay 渲染，避免双卡重叠闪动
			const dockOwnsGuide = origin !== "subagent" && guideName !== null && guideVisible(guideName) && items.length === 0
				&& (heroGuideMountCount === 0 || (summary != null && summary.blank !== true));
			const rect = useCardRect(anchorRef, items.length > 0 || dockOwnsGuide);
			const dockGuideReady = useStableRect(rect, !booting && setupSettled && dockOwnsGuide);
			const now = useNow(items.some((item) => item.phase === "run"));
			useAutoReturn(origin === "subagent" ? void 0 : sessionId, byId, openRouter);
			const bubbleEls = useRef(new Map());
			const registerEl = (id, el) => {
				if (el === null) bubbleEls.current.delete(id);
				else bubbleEls.current.set(id, el);
			};
			useShiftAnimation(bubbleEls);
			const requested = useRef(null);
			useEffect(() => {
				if (catalog !== void 0 || sessionId === void 0 || requested.current === sessionId) return;
				requested.current = sessionId;
				refreshCatalog(sessionId);
			}, [catalog, sessionId, refreshCatalog]);
			const anchor = h("span", { ref: anchorRef, className: "cc-dock-anchor", "aria-hidden": true });
			// 右栏里打开的 Worker 记录也有输入框；只在主会话上挂吉祥物和气泡。
			const active = origin !== "subagent" && rect !== null;
			const wkColor = MODULE_LOOKS[sessionTitle]?.wk ?? "#4d6bfe";
			const hasBubbles = active && items.length > 0;
			// 「正在输入」占位：Pod 在想、或有帮手在跑（含气泡飞回的那一段）时一直在；画在对话流末尾（流容器的 ::after，见 CSS），这里只管开关
			const waiting = active && (state !== "idle" || items.length > 0);
			const waitShown = useLinger(waiting, 260);
			const waitValue = waitShown ? (waiting ? "on" : "leaving") : null;
			const flowCard = rect?.card ?? null;
			useEffect(() => {
				const flow = findFlow(flowCard);
				if (flow === null || waitValue === null) return void 0;
				flow.setAttribute("data-cc-waiting", waitValue);
				return () => flow.removeAttribute("data-cc-waiting");
			}, [waitValue, flowCard]);
			// 只标记主会话这一张卡片（右栏 Worker 记录也有输入框卡片，不能波及）
			const card = rect?.card ?? null;
			useEffect(() => {
				if (card === null || inputActions == null) return void 0;
				composerInputActions.set(card, inputActions);
				return () => {
					if (composerInputActions.get(card) === inputActions) composerInputActions.delete(card);
				};
			}, [card, inputActions]);
			useEffect(() => {
				// 有气泡时在卡片上方让出一条停靠带，气泡不再盖住上面的消息
				if (card === null) return void 0;
				card.toggleAttribute("data-cc-bubbles", hasBubbles);
				return () => card.removeAttribute("data-cc-bubbles");
			}, [card, hasBubbles]);
			if (!active) return anchor;
			const aboveCard = window.innerHeight - rect.top;
			const bubblesLeft = rect.left + 6;
			// 宠物已移到顶部；Worker 气泡在输入框上方原地淡入淡出。
			const home = null;
			const overlay = h(Fragment, null,
				dockGuideReady ? h(GuideCard, { key: guideName, name: guideName, rect, inputActions }) : null,
				h("div", { className: "cc-bubbles", "aria-live": "polite", style: { left: bubblesLeft, bottom: aboveCard - 2, maxWidth: Math.max(160, rect.left + rect.width - bubblesLeft - 8), "--cc-wk": wkColor } },
					items.map((item) => h(Bubble, { key: item.id, sessionId, item, live: item.kind === "muse" ? muse.find((task) => task.id === item.taskId) ?? null : item.external ? gemini.find((task) => task.cwd === item.cwd && (task.turns ?? 1) === item.turns) ?? null : null, now, home, openWorker, stopWorker, registerEl }))));
			return h(Fragment, null, anchor, ReactDOM.createPortal(overlay, document.body));
		}

		/** Services this plugin reads. */
		const inject = ["slots", "uiWorkspace", "sidebarRight", "sessions", "uiConversation", "layout", "workspaces", "theme", "remote", "remote.session", "remote.subagents", "remote.workspaceFiles"];

		/**
		 * 新到的最终回复逐段揭示：第一段立刻出，之后每段前先显示「正在输入」，像连发几条消息。
		 * 整页挂载、切会话、滚动重挂出来的旧回复一律不动（MutationObserver 回调在绘制前执行，藏起来的段不会闪一下）。
		 */
		function startResponseReveal() {
			if (REDUCED_MOTION) return () => {};
			const done = new Set(); // 已揭示过或决定不揭示的回复，按流水项 key 记
			const timers = new Set();
			let quietUntil = performance.now() + 2000; // 刚加载时整页正在挂载，先不揭示
			const keyOf = (md) => md.closest("[data-chat-flow-key]")?.getAttribute("data-chat-flow-key") ?? null;
			const markAllDone = () => {
				for (const md of document.querySelectorAll(RESPONSE_MD)) {
					const key = keyOf(md);
					if (key !== null) done.add(key);
				}
			};
			const later = (fn, ms) => {
				const id = setTimeout(() => {
					timers.delete(id);
					fn();
				}, ms);
				timers.add(id);
			};
			const reveal = (md) => {
				let shown = 1;
				let idleMs = 0;
				let spentMs = 0;
				const finish = () => {
					md.removeAttribute("data-cc-shown");
					md.removeAttribute("data-cc-typing");
				};
				const step = () => {
					if (!md.isConnected) return;
					if (shown >= REVEAL_MAX) {
						finish();
						return;
					}
					// 回复可能还在流式生成：段都出完了就再等一会儿，迟迟没有新段才收尾
					if (shown >= md.children.length) {
						md.removeAttribute("data-cc-typing");
						idleMs += REVEAL_IDLE_POLL_MS;
						if (idleMs >= REVEAL_IDLE_MS) finish();
						else later(step, REVEAL_IDLE_POLL_MS);
						return;
					}
					idleMs = 0;
					md.setAttribute("data-cc-typing", "");
					const chars = md.children[shown - 1]?.textContent.length ?? 0;
					const wait = Math.min(REVEAL_CAP_MS, REVEAL_BASE_MS + chars * REVEAL_PER_CHAR_MS);
					if (spentMs + wait > REVEAL_TOTAL_MS) {
						finish();
						return;
					}
					spentMs += wait;
					later(() => {
						shown += 1;
						md.setAttribute("data-cc-shown", String(shown));
						step();
					}, wait);
				};
				md.setAttribute("data-cc-revealing", "");
				md.setAttribute("data-cc-shown", "1");
				step();
			};
			const countFlowItems = (records) => {
				let count = 0;
				for (const record of records) {
					for (const node of record.addedNodes) {
						if (node.nodeType !== 1) continue;
						if (node.matches("[data-chat-flow-key]")) count += 1;
						count += node.querySelectorAll("[data-chat-flow-key]").length;
					}
				}
				return count;
			};
			const BUS_RECEIPT_PREFIX = "[模块任务回执 |";
			const tagBusReceipts = (root = document) => {
				for (const item of root.querySelectorAll('[data-chat-flow-kind="user"], [data-chat-flow-kind="steering"]')) {
					if (item.hasAttribute("data-cc-bus-receipt")) continue;
					const text = (item.textContent || "").trimStart();
					if (text.startsWith(BUS_RECEIPT_PREFIX)) item.setAttribute("data-cc-bus-receipt", "1");
				}
			};
			const observer = new MutationObserver((records) => {
				tagBusReceipts();
				const now = performance.now();
				if (countFlowItems(records) > MOUNT_BATCH) quietUntil = now + 1500;
				if (now < quietUntil) {
					markAllDone();
					return;
				}
				for (const record of records) {
					for (const node of record.addedNodes) {
						if (node.nodeType !== 1) continue;
						const fresh = node.matches('[data-chat-flow-kind="user"]') ? [node] : [...node.querySelectorAll('[data-chat-flow-kind="user"]')];
						for (const item of fresh) {
							if (item.hasAttribute("data-cc-bus-receipt")) continue;
							// 只给最新的这一条（滚动时虚拟列表重新挂出来的旧消息不动）
							const kinds = document.querySelectorAll("[data-chat-flow-kind]");
							if (kinds[kinds.length - 1] !== item) continue;
							item.setAttribute("data-cc-enter", "");
							later(() => item.removeAttribute("data-cc-enter"), 450);
						}
					}
				}
				const all = document.querySelectorAll(RESPONSE_MD);
				const md = all[all.length - 1];
				if (md === undefined) return;
				const key = keyOf(md);
				if (key === null || done.has(key)) return;
				done.add(key);
				reveal(md);
			});
			markAllDone();
			tagBusReceipts();
			observer.observe(document.body, { childList: true, subtree: true });
			return () => {
				observer.disconnect();
				for (const id of timers) clearTimeout(id);
				for (const md of document.querySelectorAll("[data-cc-shown], [data-cc-typing]")) {
					md.removeAttribute("data-cc-shown");
					md.removeAttribute("data-cc-typing");
				}
			};
		}

		/**
		 * 手机键盘弹起时让整页缩到键盘上方，输入框不被盖住。
		 * 一层：viewport 加 interactive-widget=resizes-content（Chrome/Edge/Firefox 认）。
		 * 二层：浏览器不认时，可视区域比窗口矮出一截就是键盘，把页面高度收到可视区域。
		 */
		function startKeyboardFit() {
			const KEYBOARD_MIN_PX = 120;
			const meta = document.querySelector('meta[name="viewport"]');
			const original = meta?.getAttribute("content") ?? null;
			if (meta !== null && original !== null && !/interactive-widget/.test(original)) {
				meta.setAttribute("content", `${original}, interactive-widget=resizes-content`);
			}
			const vv = window.visualViewport;
			const root = document.documentElement;
			const fit = () => {
				// 双指放大时可视区域也会变矮，那不是键盘
				const covered = vv !== null && vv !== undefined && vv.scale < 1.05 && window.innerHeight - vv.height > KEYBOARD_MIN_PX;
				if (covered) {
					root.style.setProperty("--cc-vvh", `${Math.round(vv.height)}px`);
					root.setAttribute("data-cc-keyboard", "");
					window.scrollTo(0, 0);
				} else {
					root.removeAttribute("data-cc-keyboard");
					root.style.removeProperty("--cc-vvh");
				}
			};
			vv?.addEventListener("resize", fit);
			fit();
			return () => {
				vv?.removeEventListener("resize", fit);
				root.removeAttribute("data-cc-keyboard");
				root.style.removeProperty("--cc-vvh");
				if (meta !== null && original !== null) meta.setAttribute("content", original);
			};
		}

		function apply(ctx) {
			ctx.effect(() => {
				const tag = document.createElement("style");
				tag.dataset.plugin = PLUGIN_ID;
				tag.textContent = CSS;
				document.head.appendChild(tag);
				return () => tag.remove();
			}, "pod-ui: styles");
			ctx.effect(() => {
				skinStore.paint();
				return () => document.documentElement.removeAttribute("data-cc-skin");
			}, "pod-ui: light skin");
			ctx.effect(startResponseReveal, "pod-ui: response reveal");
			ctx.effect(startKeyboardFit, "pod-ui: keyboard fit");
			ctx.effect(startAttachmentKeeper, "pod-ui: keep composer attachments");
			ctx.effect(() => () => {
				themePour.dispose();
			}, "pod-ui: theme pour");
			ctx.effect(() => {
				if (typeof ReactDOMClient?.createRoot !== "function") return void 0;
				const host = document.createElement("div");
				host.id = "cc-browser-root";
				document.body.appendChild(host);
				const root = ReactDOMClient.createRoot(host);
				root.render(h(BrowserSplitPane));
				return () => {
					try { root.unmount(); } catch {}
					host.remove();
					delete document.documentElement.dataset.ccBrowserOpen;
					delete document.documentElement.dataset.ccBrowserDragging;
				};
			}, "pod-ui: browser split pane");
			ctx.effect(() => {
				const list = ctx.workspaces.list;
				const sync = () => {
					const snapshot = list.getSnapshot();
					const ids = snapshot?.archivedSessionIds;
					if (!Array.isArray(ids)) return;
					const firstReady = !archivedReady;
					archivedSessions = new Set(ids);
					pinnedSessions = new Set(snapshot.pinnedSessionIds ?? []);
					archivedReady = true;
					if (firstReady) notifyPending();
				};
				sync();
				return list.subscribe(sync);
			}, "pod-ui: archived sessions");
			ctx.effect(() => {
				if (performance.now() > AUTO_RETURN_WINDOW_MS) {
					autoReturnDone = true;
					return () => {};
				}
				setBooting(true);
				const acted = () => {
					userActed = true;
					setBooting(false);
				};
				document.addEventListener("pointerdown", acted, { capture: true, once: true });
				document.addEventListener("keydown", acted, { capture: true, once: true });
				const timeout = setTimeout(() => setBooting(false), BOOT_TIMEOUT_MS);
				return () => {
					clearTimeout(timeout);
					document.removeEventListener("pointerdown", acted, { capture: true });
					document.removeEventListener("keydown", acted, { capture: true });
					setBooting(false);
				};
			}, "pod-ui: boot splash");
			ctx.uiConversation.events.register(workflowMemberLabelDefinition);
			let podConfigActive = true;
			const boardDisposers = [];
			ctx.effect(() => () => {
				podConfigActive = false;
				for (const stop of boardDisposers.splice(0)) stop();
			}, "pod-ui: config");
			loadPodConfig().then((loaded) => {
				if (!podConfigActive) return;
				if (loaded.externalBoards.gemini) startGeminiBoard(ctx.remote.workspaceFiles, boardDisposers);
				if (loaded.externalBoards.muse) startMuseBoard(ctx.remote.workspaceFiles, boardDisposers);
			});
			loadSetupStatus();
			turnTimes.session = ctx.remote.session;
			ctx.effect(() => startModuleStatus(ctx.remote.workspaceFiles), "pod-ui: module status");
			const renameSession = async (id, title) => {
				if (typeof ctx.sessions.rename === "function") await ctx.sessions.rename(id, title);
				else await renameViaGateway(id, title);
			};
			// 认领新会话：模块 = 改成模块名并置顶；主会话 = 新的改名「Pod」并置顶，旧主会话取消置顶、改名留档
			const bindSession = async (pending, id) => {
				if (pending.kind === "module") {
					// 模块换新会话：旧会话先退下来（取消置顶、改名留档），新会话接任
					const old = pending.previousModule;
					if (old != null && old !== id) {
						const day = new Date();
						await ctx.workspaces.unpinSession(old);
						await renameSession(old, `旧 ${pending.name} ${day.getMonth() + 1}-${day.getDate()}`);
					}
					await renameSession(id, pending.name);
					await ctx.workspaces.pinSession(id);
					return;
				}
				await renameSession(id, MAIN_TITLE);
				await ctx.workspaces.pinSession(id);
				const old = pending.previousMain;
				if (old != null && old !== id) {
					const day = new Date();
					await ctx.workspaces.unpinSession(old);
					await renameSession(old, `旧主会话 ${day.getMonth() + 1}-${day.getDate()}`);
				}
			};
			// 开新会话；给了目录就先把目录登记成 dsh 工作区（幂等），再在那里开；支持透传原生 StartSessionOptions（如 { prompt, whenDraftExists }）
			const startSession = async (dir, options) => {
				ctx.layout.selectPanel(null);
				if (typeof dir !== "string") {
					ctx.uiWorkspace.startSession(void 0, options);
					return;
				}
				await ensureDir(dir);
				const created = await ctx.workspaces.create({ path: dir });
				const workspace = created?.workspace ?? created?.value?.workspace ?? created;
				const workspaceId = workspace?.workspaceId ?? workspace?.id;
				if (typeof workspaceId !== "string") throw new Error(`pod-ui: 无法登记工作区 ${dir}`);
				ctx.uiWorkspace.startSession(workspaceId, options);
			};
			const brandActions = () => ({
				// 打开过「插件」「自动化任务」面板时，先退回对话视图
				openRouter: (id) => {
					if (id === null) return;
					ctx.layout.selectPanel(null);
					ctx.uiWorkspace.openSession(id);
				},
				openSession: (id) => {
					ctx.layout.selectPanel(null);
					ctx.uiWorkspace.openSession(id);
				},
				startSession,
				bindSession,
				openPanel: (id) => {
					ctx.layout.selectPanel(id);
				},
				expandSidebar: () => {
					if (document.querySelector('[data-sidebar-collapsed="true"]') !== null) ctx.layout.toggleSidebar();
				},
				// 设置没有公开接口（只注册了快捷键），代理侧栏账号菜单里的「设置」项
				openSettings: () => {
					proxyMenuItem(document.querySelector('[data-slot="settings.launcher"] button[aria-haspopup="menu"]'), TEXT.settings);
				}
			});
			const dockActions = () => ({
				openWorker: (parentSessionId, item) => {
					const query = new URLSearchParams({ parent: parentSessionId, mode: item.mode ?? "continuable" });
					try {
						ctx.sidebarRight.openResource(`${SUBAGENT_CHAT_ADDRESS}${encodeURIComponent(item.id)}?${query}`, { kind: "subagentchat", preferNewPane: true });
					} catch {
						ctx.uiWorkspace.openSession(item.id);
					}
				},
				stopWorker: async (parentSessionId, item) => {
					const targetId = item.external ? item.childId : item.id;
					if (!targetId) return;
					const result = await ctx.remote.subagents.interruptByParent(targetId, parentSessionId, "continuable");
					if (result?.ok !== true) throw new Error(result?.error?.message ?? "interruptByParent failed");
				},
				refreshCatalog: (sessionId) => {
					ctx.sessions.refreshProjections(sessionId);
				},
				openRouter: (id) => {
					ctx.uiWorkspace.openSession(id);
				}
			});
			ctx.slots.inject("sidebar.brand.mark", () => ctx.slots.inject("sidebar.brand.name", function* () {
				yield ctx.slots.register({ name: "sidebar.brand.mark", priority: 10, inject: brandActions }, BrandMark);
				yield ctx.slots.register({ name: "sidebar.brand.name", priority: 10 }, BrandName);
			}));
			const search = {
				// 会话内容全文搜索：服务端索引没开（openAt: never）时报 disabled，之后本页不再请求，只按标题搜
				content: async (query, signal) => {
					if (fullTextOff) return [];
					try {
						if (typeof ctx.remote.session?.search !== "function") return [];
						return unwrap(await ctx.remote.session.search({ query }, signal), "会话全文搜索").items ?? [];
					} catch (error) {
						if (/disabled/i.test(String(error?.message ?? error))) fullTextOff = true;
						else if (!signal.aborted) console.error("pod-ui: 会话全文搜索失败", error);
						return [];
					}
				},
				memory: (sessionId, signal) => loadMemory(ctx.remote.workspaceFiles, sessionId, signal),
				// 记忆文件在右侧栏预览（按主会话的工作区解析相对路径）
				openMemory: (sessionId, name) => {
					ctx.sidebarRight.openResource(`dsh-resource://file/session/${encodeURIComponent(sessionId)}/${MEMORY_DIR}/${encodeURIComponent(name)}`);
				}
			};
			const moduleActions = () => ({
				workspacesList: ctx.workspaces.list,
				openSession: (id) => {
					ctx.layout.selectPanel(null);
					ctx.uiWorkspace.openSession(id);
				},
				startSession,
				search
			});
			const subscribeTheme = (listener) => ctx.on("theme/change", listener);
			const interruptWorkers = async (byId, scope, modSlug) => {
				if (!byId || typeof ctx.remote?.subagents?.interruptByParent !== "function") return 0;
				const targets = [];
				for (const s of Object.values(byId)) {
					if (!s || s.running !== true || !s.parentId) continue;
					if (scope === "global") {
						targets.push({ id: s.id, parentId: s.parentId });
					} else if (scope === "module" && modSlug) {
						const parent = byId[s.parentId];
						const pSlug = moduleSlugOf(parent?.cwd, MAIN_DIR) ?? (parent?.title ?? "").trim().toLowerCase();
						if (pSlug === modSlug.toLowerCase()) targets.push({ id: s.id, parentId: s.parentId });
					}
				}
				let stopped = 0;
				for (const t of targets) {
					try {
						const res = await ctx.remote.subagents.interruptByParent(t.id, t.parentId, "continuable");
						if (res?.ok === true) stopped += 1;
					} catch {
						// ignore individual interrupt error
					}
				}
				return stopped;
			};
			ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
				name: "sidebar.footer.action",
				id: "pod-side-foot",
				inject: () => ({
					theme: ctx.theme,
					subscribeTheme,
					files: ctx.remote.workspaceFiles,
					openSession: (id) => {
						ctx.layout.selectPanel(null);
						ctx.uiWorkspace.openSession(id);
					},
					onInterruptWorkers: interruptWorkers,
					openSettings: () => proxyMenuItem(document.querySelector('[data-slot="settings.launcher"] button[aria-haspopup="menu"]'), TEXT.settings)
				})
			}, SideFoot));
			ctx.slots.inject("settings.section", () => ctx.slots.register({ name: "settings.section", id: "pod-profile", order: 890, label: () => "个人资料" }, ProfileSection));
			// 单一插槽里 priority 最低者渲染：原生工作区树是 0，这里用 -10 把它遮住
			ctx.slots.inject("sidebar.workspaces", () => ctx.slots.register({ name: "sidebar.workspaces", priority: -10, inject: moduleActions }, ModuleList));
			const openSessionClean = (id) => {
				ctx.layout.selectPanel(null);
				ctx.uiWorkspace.openSession(id);
			};
			ctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({
				name: "conversation.session.header.actions",
				id: "pod-session-head",
				order: -1000,
				inject: () => ({ openSession: openSessionClean })
			}, SessionHead));
			ctx.slots.inject("conversation.session.header.utilities", () => ctx.slots.register({
				name: "conversation.session.header.utilities",
				id: "pod-header-more",
				order: 1000,
				inject: () => ({
					theme: ctx.theme,
					subscribeTheme,
					// 模块 = 置顶的会话；设为模块时顺手改成身份名
					setModule: async (id, name) => {
						await renameSession(id, name);
						await ctx.workspaces.pinSession(id);
					},
					unsetModule: (id) => ctx.workspaces.unpinSession(id),
					// 内置模块在它的专属目录里开新会话（旧会话若开在别处，借这次搬过去），其它模块沿用原来的目录；第一条消息发出后接任这个模块
					renewModule: (id, name, cwd, byId) => {
						const dir = (MODULE_CATALOG.find((entry) => entry.name === name)?.dir ?? (typeof cwd === "string" && cwd !== "" ? cwd : MAIN_DIR)).replace(/\/+$/, "");
						beginPending({ kind: "module", name, previousModule: id, dir }, byId);
						startPendingSession(startSession, dir);
					}
				})
			}, HeaderMore));
			ctx.slots.inject("conversation.hero.brand.mark", () => ctx.slots.register({
				name: "conversation.hero.brand.mark",
				priority: 10,
				inject: () => ({
					openSession: openSessionClean,
					startMain: (byId, prompt) => {
						beginPending({ kind: "main", name: MAIN_TITLE, previousMain: pickRouterId(byId), dir: MAIN_DIR }, byId);
						return startSession(MAIN_DIR, typeof prompt === "string" && prompt !== "" ? { prompt, whenDraftExists: "append" } : void 0);
					}
				})
			}, HeroMark));
			ctx.slots.inject("conversation.composer.dock", () => ctx.slots.register({
				name: "conversation.composer.dock",
				id: "pod-bubbles",
				order: 100,
				inject: dockActions
			}, DockOverlay));
		}

		module.exports.apply = apply;
		module.exports.inject = inject;
		return module.exports;
	}
});
