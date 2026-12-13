import { defineConfig } from "eslint/config";

export default defineConfig([
	{
		files: ["**/*.js"],
		languageOptions: {
			ecmaVersion: 2022,
			sourceType: "script",
			globals: {
				console: "readonly",
				process: "readonly",
				Buffer: "readonly",
				require: "readonly",
				setTimeout: "readonly",
				setInterval: "readonly",
				clearTimeout: "readonly",
				clearInterval: "readonly",
				__dirname: "readonly",
				exports: "readonly",
				module: "readonly"
			}
		},
		rules: {
			"no-undef": "error",
			"no-unused-vars": "warn"
		}
	},
	{
		files: ["test/**/*.js"],
		languageOptions: {
			globals: {
				global: "readonly"
			}
		}
	},
	{
		files: ["client/**/*.js"],
		languageOptions: {
			sourceType: "module",
			globals: {
				io: "readonly",
				sessionStorage: "readonly",
				localStorage: "readonly",
				crypto: "readonly",
				location: "readonly",
				window: "readonly",
				document: "readonly"
			}
		}
	}
]);
