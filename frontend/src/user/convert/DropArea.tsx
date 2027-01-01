import { type DragEvent, useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import styles from "./DropArea.module.css";

const hasFiles = (event: { dataTransfer: DataTransfer | null }) =>
	event.dataTransfer?.types.includes("Files") ?? false;

/** A file dropped beside the area would otherwise replace the page. */
function useNoStrayDrops() {
	useEffect(() => {
		const stop = (event: globalThis.DragEvent) => {
			if (hasFiles(event)) event.preventDefault();
		};
		addEventListener("dragover", stop);
		addEventListener("drop", stop);

		return () => {
			removeEventListener("dragover", stop);
			removeEventListener("drop", stop);
		};
	}, []);
}

interface Props {
	isLarge: boolean;
	onFiles: (files: File[]) => void;
}

export function DropArea({ isLarge, onFiles }: Props) {
	const input = useRef<HTMLInputElement>(null);
	const [isOver, setOver] = useState(false);
	useNoStrayDrops();

	const drop = (event: DragEvent) => {
		event.preventDefault();
		setOver(false);
		const files = [...event.dataTransfer.files];
		if (files.length > 0) onFiles(files);
	};

	return (
		<section
			aria-label="Add files"
			className={`${isLarge ? styles.large : styles.small} ${isOver ? styles.over : ""}`}
			onDragOver={(event) => {
				if (hasFiles(event)) setOver(true);
			}}
			onDragLeave={(event) => {
				// Moving onto a child also leaves the area.
				if (!event.currentTarget.contains(event.relatedTarget as Node | null))
					setOver(false);
			}}
			onDrop={drop}
		>
			<Button kind={isLarge ? "primary" : "plain"} onClick={() => input.current?.click()}>
				{isLarge ? "Choose files" : "Add more files"}
			</Button>
			<p className={`muted ${styles.drop}`}>or drop them here</p>
			{isLarge && (
				<p className="muted small">
					Photos, documents, spreadsheets, slides, video, audio, e-books and data files
				</p>
			)}
			<input
				ref={input}
				type="file"
				multiple
				hidden
				aria-label="Files to convert"
				onChange={({ target }) => {
					const files = [...(target.files ?? [])];
					// Otherwise choosing the same file again would change nothing.
					target.value = "";
					if (files.length > 0) onFiles(files);
				}}
			/>
		</section>
	);
}
