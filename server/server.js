// server/server.js — express + socket.io bootstrap.
//
// Static serving lives here; game state lives in lobby.js (rooms over the
// engine), the admin's chip ledger in ledger.js, the settled hands' history
// in history.js, the name registry in pins.js, the players' bank in bank.js,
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
	{ PinStore } = require("./pins.js"),
	{ BankStore } = require("./bank.js"),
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

function start ({ port = process.env.PORT || 8442, options = {}, ledgerPath = path.join(ROOT, "ledger.json"), historyPath = path.join(ROOT, "history.json"), pinsPath = path.join(ROOT, "pins.json"), bankPath = path.join(ROOT, "bank.json"), adminPassword, adminThrottle } = {}) {
	let app = buildApp(),
		server = http.createServer(app),
		io = socketio(server, { cors: { origin: "*" } }),
		sessions = new Sessions(),
		ledger = new LedgerStore(ledgerPath),
		history = new HistoryStore(historyPath),
		pins = new PinStore(pinsPath),
		bank = new BankStore(bankPath),
		lobby = new Lobby({ io: io, sessions: sessions, ledger: ledger, history: history, pins: pins, bank: bank, options: Object.assign({}, DEFAULTS, options) });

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
				pins: pins,
				bank: bank,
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
	});
}

module.exports = { start: start };