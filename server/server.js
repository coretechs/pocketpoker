// server/server.js — express + socket.io bootstrap.
//
// Static serving lives here; game state lives in lobby.js (rooms over the
// engine, the default tables seeded from the committed tables.json), the
// admin's chip ledger in ledger.js, the settled hands' history in history.js,
// the players' bank in bank.js, the tables' talk in chat.js,
// socket ↔ player binding in connection.js, the protocol v1 handlers in
// handlers.js, and the /admin back office in admin.js. Run directly to serve,
// or `start()` from tests.

const compress = require("compression"),
	socketio = require("socket.io"),
	express = require("express"),
	favicon = require("serve-favicon"),
	http = require("node:http"),
	path = require("node:path"),
	{ Sessions } = require("./connection.js"),
	{ Lobby, DEFAULTS } = require("./lobby.js"),
	{ LedgerStore } = require("./ledger.js"),
	{ HistoryStore } = require("./history.js"),
	{ BankStore } = require("./bank.js"),
	{ ChatStore } = require("./chat.js"),
	{ wire } = require("./handlers.js"),
	{ wireAdmin, DEFAULT_PASSWORD } = require("./admin.js");

const ROOT = path.join(__dirname, ".."),
	pkg = require("../package.json");

// one per boot within the process: keeps two boots inside the same
// millisecond from sharing a version
let boots = 0;

function buildApp () {
	let app = express();

	app.use(favicon(path.join(ROOT, "images/favicon.ico")));
	app.use("/css", express.static(path.join(ROOT, "css")));
	app.use("/images", express.static(path.join(ROOT, "images")));
	app.use("/client", express.static(path.join(ROOT, "client")));
	app.use(compress());

	app.get("/", (req, res) => {
		res.sendFile(path.join(ROOT, "html/index.html"));
	});

	// the admin back office page; its data is gated by adminLogin over the
	// socket bus, so the shell itself carries nothing secret
	app.get("/admin", (req, res) => {
		res.sendFile(path.join(ROOT, "html/admin.html"));
	});

	return app;
}

function start ({ port = process.env.PORT || 8442, options = {}, tablesPath = path.join(ROOT, "tables.json"), ledgerPath = path.join(ROOT, "ledger.json"), historyPath = path.join(ROOT, "history.json"), bankPath = path.join(ROOT, "bank.json"), chatPath = path.join(ROOT, "chat.json"), adminPassword, adminThrottle } = {}) {
	let app = buildApp(),
		server = http.createServer(app),
		io = socketio(server, { cors: { origin: "*" } }),
		sessions = new Sessions(),
		ledger = new LedgerStore(ledgerPath),
		history = new HistoryStore(historyPath),
		bank = new BankStore(bankPath),
		chat = new ChatStore(chatPath),
		lobby = new Lobby({ io: io, sessions: sessions, ledger: ledger, history: history, bank: bank, chat: chat, tablesPath: tablesPath, options: Object.assign({}, DEFAULTS, options) });

	let adminPw = adminPassword || process.env.ADMIN_PASSWORD;
	if(!adminPw) console.warn('[admin] ADMIN_PASSWORD is not set — the default "' + DEFAULT_PASSWORD + '" is in effect; set it for anything beyond localhost');

	// the version clients refresh against: the package's plus this boot's
	// stamp. A restart is the deploy event that ships the CSS/JS changes, so
	// the stamp is the honest change detector — open tabs learn it from the
	// hello on reconnect and reload when it disagrees with the one their page
	// first saw.
	let version = pkg.version + "+" + Date.now() + "." + (++boots);

	wire(io, lobby, sessions, lobby.deps.options, version);
	let admin = wireAdmin(io, lobby, sessions, adminPw, adminThrottle);
	lobby.deps.adminSync = admin.push;

	return new Promise(resolve => {
		server.listen(port, () => {
			resolve({
				server: server,
				io: io,
				lobby: lobby,
				sessions: sessions,
				ledger: ledger,
				history: history,
				bank: bank,
				chat: chat,
				port: server.address().port,
				close: () => new Promise(res => {
					io.close();
					lobby.halt();          // the seated cash out to the bank; rooms stop cycling hands behind the closed door
					sessions.clearGrace(); // no seat stands itself up after the grace lapses
					server.close(res);
				})
			});
		});
	});
}

if(require.main === module) {
	start().then(srv => {
		console.log("Express server started on port " + srv.port);
		// the exit rides close(): the halt cashes every seated stack out to
		// the bank, and a signal that skips it loses those credits — the
		// buy-in's debit already saved, the balance left at its post-seat
		// zero and the stack gone with the run. close()'s synchronous first
		// half (io, halt, grace) lands the credit before server.close waits
		// on connections, so the second signal's at-once exit — a hung
		// close's own escape — is safe on the money.
		let closing = false;
		for(let sig of [ "SIGINT", "SIGTERM", "SIGHUP" ]) {
			process.on(sig, () => {
				if(closing) process.exit(0);
				closing = true;
				srv.close().then(() => process.exit(0), () => process.exit(0));
			});
		}
	});
}

module.exports = { start: start };