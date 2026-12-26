import copy from "copy-to-clipboard";
import { useFeedback } from "@/components/ui/product/feedback";

export function useCopyText() {
    const { message } = useFeedback();

    return (value: string, successText = "已复制") => {
        void Promise.resolve(copy(value))
            .then((copied) => {
                if (copied) {
                    message.success(successText);
                } else {
                    message.error("复制失败，请手动选中复制");
                }
            })
            .catch(() => {
                message.error("复制失败，请手动选中复制");
            });
    };
}
