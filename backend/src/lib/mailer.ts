import { createTransport } from "nodemailer";

export interface Mail {
	to: string;
	subject: string;
	text: string;
}

export interface Mailer {
	send(mail: Mail): Promise<void>;
}

export function smtpMailer(url: string, from: string): Mailer {
	const transport = createTransport(
		{ url, connectionTimeout: 5_000, greetingTimeout: 5_000, socketTimeout: 5_000 },
		{ from },
	);

	return {
		async send(mail) {
			await transport.sendMail(mail);
		},
	};
}
